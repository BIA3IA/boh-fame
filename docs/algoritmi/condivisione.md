# Condividere tra persone: case e gruppi

Progetto per l'issue #43, scritto prima del codice. Serve al calendario condiviso (#29) e al
pianificatore di più giorni (#4). È un anticipo di R2, «Collaborazione persistente tra account»
(spec §3 e §17.1).

Le domande aperte sono state decise il 18/12/2026 su delega della proprietaria: sono nel §14, e si
possono ancora cambiare. `docs/decisions.md` («Condivisione tra persone: case e gruppi») rimanda
qui.

Il testo è pensato per essere letto da Bianca. Query, nomi di file e ordine dei lock stanno in
fondo, nell'appendice «Per chi scrive il codice».

Parole usate qui:

- **persona**: un account PocketID. Gli ospiti (sessioni senza account) sono un caso a parte.
- **casa**: poche persone che condividono dispensa, liste e calendario, a lungo.
- **gruppo** o **stanza**: quello che c'è oggi in «Gruppi», cioè scegliere insieme cosa mangiare
  stasera, con voto o ruota, per 72 ore.

In breve:

1. **Due cose diverse, una sola regola.** La casa dura nel tempo ed è solo per chi ha un account.
   Il gruppo resta com'è: dura 72 ore ed è aperto anche agli ospiti. Inviti e controlli d'accesso
   usano lo stesso codice.
2. **Ogni cosa ha un solo padrone**: una persona oppure una casa, mai tutte e due.
3. **Le cose di casa le cambiano tutti i membri.** Gestire la casa (inviti, togliere persone,
   eliminarla) spetta agli amministratori, e c'è sempre qualcuno che la gestisce, anche se gli
   amministratori spariscono.
4. **Le cose personali restano personali**: allergie, preferite, storico, ricette proprie, negozi e
   prezzi propri. Le allergie pesano nei consigli di casa e nessuno le vede scritte, ma chi vive
   con te può dedurle (§7.1).
5. **La migrazione aggiunge e non toglie.** Le tabelle nuove si aggiungono, le colonne nuove partono
   vuote, e tutto quello che esiste oggi resta personale com'è.

## 1. Da dove partiamo

Cosa c'è oggi nel codice (`packages/db/src/schema.ts`, `apps/api/src/routes/{rooms,lists,pantries}.ts`,
`origin/main` a `ddc2f5a`):

| Cosa | Com'è fatto oggi |
|---|---|
| Stanze (`rooms`) | Una persona le crea e ne è host. Durano 72 ore (`ROOM_TTL_HOURS`), poi restano leggibili per 7 giorni e si cancellano. Modi: voto o ruota. Aperte anche agli ospiti. |
| Inviti (`room_invites`) | Token da 192 bit nel frammento del link (`/invito#…`); sul server c'è solo lo SHA-256. Scade con la stanza e si revoca creandone uno nuovo. Nessun limite di usi: chiunque abbia il link entra. Solo l'host **crea** i link. |
| Membri (`room_members`) | Una riga per persona e stanza, con ruolo `host` o `member` e stato `active`, `left` o `removed`. Chi è stato tolto e riprova a entrare riceve 403 («Sei stato tolto da questa stanza»). I vincoli (dieta, ingredienti esclusi) stanno nella riga e sono privati: all'host arriva solo l'unione, senza nomi. |
| Dispensa condivisa (`room_shared_items`) | Una **copia** delle righe scelte dalla propria dispensa. La dispensa vera non si legge mai. |
| Ricette condivise (`room_recipe_shares`) | **Una revisione** di una ricetta privata, resa leggibile nella stanza. |
| Dispense (`pantries`) | Di una sola persona (`owner_principal_id`), solo con account. Gli eventi di consumo e acquisto (`inventory_events`) sanno già chi li ha fatti, e il loro `operation_id` impedisce di applicare due volte la stessa operazione. |
| Liste (`shopping_lists`) | Di una sola persona. La lista della stanza è dell'host, ha `room_id` e non compare in «Le tue liste»: le rotte delle liste personali la escludono (`room_id IS NULL`). Tutti spuntano; solo l'host cambia la struttura. |
| Controllo d'accesso | `access()` delle stanze restituisce la stanza solo a un membro attivo, altrimenti 404. Liste e dispense filtrano per `owner_principal_id`, altrimenti 404. `requireAccount` risponde 401 senza sessione e 403 `ACCOUNT_REQUIRED` agli ospiti. |
| Cancellare un account | `DELETE /me/data` è **una sola cancellazione** del principal, e il resto se ne va a cascata. La pulizia notturna degli account inattivi cancella a lotti nello stesso modo. Nessuna delle due esegue codice per la singola persona. |
| Tempo reale | Polling solo nelle stanze: la stanza ogni 3 s (con ETag, quindi 304 se non è cambiato niente), la lista della stanza ogni 4 s (senza ETag). Solo con la scheda visibile, con un ritardo crescente dopo gli errori. Le liste personali non si aggiornano da sole. Nessun websocket. |
| Spunte | Si manda il valore (`checked: true/false`), mai «inverti». Ripetere lo stesso valore non fa niente. Oggi però una spunta **alza la versione della riga**, e le altre modifiche della riga (nota, prezzo pagato) chiedono quella versione: chi scrive il prezzo mentre l'altra spunta riceve un 409 inutile. |
| «Ho cucinato» | Il browser genera un `operation_id` per scheda (`apps/web/src/lib/operation.ts`). Lo stesso telefono non scala due volte; due telefoni diversi sì. |

Le allergie e i cibi che non mangi (#24) sono in corso: saranno salvati nell'account e privati.
Questo documento li usa senza decidere come sono fatti.

## 2. Cosa prendiamo da Mealie, e cosa no

Solo idee: Mealie è AGPL e non copiamo codice.

- **Lo prendiamo**: la divisione tra «cose di casa» (calendario, liste, dispensa) e «cose mie».
  Permessi semplici per persona. Inviti con un link.
- **Non lo prendiamo**: il livello «gruppo sopra le case». Da noi le ricette sono già divise in
  pubbliche (gli import) e private (le proprie), e un gruppo di amici è un gioco di una sera, non un
  contenitore. Un livello in più complicherebbe tutto senza servire a una casa di 2–6 persone.
- **Visibilità pubblica**: in Mealie una ricetta è pubblica solo se lo sono gruppo, casa e ricetta.
  Da noi la casa non rende mai pubblico niente. Una ricetta è pubblica o no per conto suo
  (decisione «Ricette pubbliche» del 18/12/2026), e calendario, liste e dispense di casa non sono
  mai pubblici.

## 3. Il modello

### 3.1 La casa

Una casa è un gruppo di **1–6 persone con account** (nasce con una persona, che poi invita le
altre). Non serve che sia una casa vera: «Casa Milano», «Casa di mamma», «Noi due» per una coppia
che non vive insieme ma fa la spesa e il calendario insieme.

La casa ha:

- un nome (1–60 caratteri);
- i membri, ognuno col nome con cui lo vedono gli altri in casa (1–40 caratteri, come nelle stanze).
  Due persone non possono avere lo stesso nome nella stessa casa (senza badare a maiuscole e
  accenti): chi entra legge «C'è già una Giulia in casa: scegli un altro nome»;
- le sue dispense (di solito una), le sue liste e il suo calendario (uno per casa).

Ruoli, solo due:

| Ruolo | Cosa può fare in più |
|---|---|
| **Amministratore** | Rinominare la casa, invitare (sempre), revocare qualunque invito, togliere persone, nominare e togliere amministratori, eliminare la casa. Chi crea la casa è amministratore. |
| **Membro** | Usa tutto quello che è della casa: dispensa, liste, calendario. Crea inviti solo se la casa lo permette (interruttore «Anche gli altri possono invitare», spento di default) e revoca quelli che ha creato. |

Gli amministratori possono essere più di uno. Chi ha creato la casa **non ha poteri in più** degli
altri amministratori: un amministratore può togliere il ruolo a un altro, o toglierlo dalla casa,
anche se è chi l'ha creata. L'unico limite è che non si resta mai a zero amministratori (decisione 4).

**C'è sempre qualcuno che gestisce la casa.** Se in casa non c'è nessun amministratore attivo (per
esempio perché l'unico ha cancellato l'account), gestisce la casa il membro attivo entrato per
primo. Non lo «promuove» nessuno: lo calcola ogni volta il controllo d'accesso. Serve così perché la
cancellazione di un account avviene tutta a cascata nel database (§1) e non esegue codice per
avvisare la casa. La pagina «Gestisci la casa» dice «Gestisce la casa: Giulia», e Giulia può
nominare altri amministratori come gli altri.

### 3.2 Il gruppo (stanza) resta com'è

Le stanze non diventano case e le case non sostituiscono le stanze:

| | Casa | Gruppo (stanza) |
|---|---|---|
| Per cosa | Vivere insieme: dispensa, liste, calendario | Scegliere insieme stasera: voto o ruota |
| Quanto dura | Finché qualcuno ci vive | 72 ore, poi solo lettura e cancellazione |
| Chi entra | Solo persone con account | Chiunque abbia il link, anche ospite |
| Quante persone | 1–6 | Fino a 12 |
| Chi decide | Gli amministratori gestiscono, tutti usano | L'host decide, tutti votano |

Cosa le unisce:

- **Lo stesso codice per gli inviti e per l'accesso** (§5 e §8): token, scadenza, usi, revoca,
  «id altrui → 404».
- **Un ponte facoltativo, dopo il calendario (#29)**, non nella prima versione (decisione 13).
  Da una casa si potrà aprire una stanza («Scegliamo insieme»). Il piatto
  scelto va nella lista o nel calendario di casa solo se lo conferma l'host. L'appartenenza
  dell'host alla casa si controlla **al momento della conferma**: se nel frattempo è uscito, la
  conferma risponde 404 e il piatto resta solo nella lista della stanza.
- **La stanza non rivela la casa.** Chi è nella stanza ma non nella casa, ospiti compresi, non vede
  niente della casa: né il nome, né che la stanza è nata da lì. La risposta della stanza non
  contiene la casa; solo l'host, che ne è membro, vede «Aperta da Casa Milano».

### 3.3 Più case per persona

**Sì, fino a 5 case per persona** (decisione 1). L'esempio della issue è reale: la casa di Milano
durante la settimana, quella dei genitori nel fine settimana.

- Nelle pagine Dispensa, Lista e Calendario, in alto, un selettore: «Mie · Casa Milano · Casa di
  mamma». L'ultima scelta si ricorda per persona. Se la casa ricordata non c'è più (sei uscita, o
  è stata eliminata), si torna a «Mie» senza errori.
- Come oggi per le dispense (spec §10.1), le scorte di case diverse **non si sommano mai**: avere il
  latte a Milano non vuol dire averlo dai genitori.
- Il calendario personale mostra anche i pasti delle case, ognuno col nome della casa, in sola
  lettura da lì: si cambiano nel calendario di casa.

Con una casa sola per persona il modello sarebbe più semplice solo in apparenza: la tabella dei
membri è la stessa, e cambierebbe soltanto un limite (5 o 1).

### 3.4 Le tabelle

Nuove:

| Tabella | Campi essenziali | Regole |
|---|---|---|
| `houses` | id, name, settings (`membersCanInvite`), created_by_principal_id, version, date | Nome 1–60 caratteri |
| `house_members` | id, house_id, principal_id, display_name, role (`admin`/`member`), state (`active`/`left`/`removed`), joined_at, left_at, removed_at, version | Una riga per persona e casa. Al massimo 6 attivi per casa e 5 case attive per persona. |
| `house_invites` | id, house_id, token_hash, created_by_member_id, expires_at, max_uses, uses, revoked_at, date | Hash unico; `max_uses` da 1 a 5; `uses` non supera `max_uses` |
| `house_recipe_shares` | house_id, recipe_id, shared_by_member_id, date | Una riga per ricetta e casa |

**Chi rientra** dopo essere uscito o stato tolto riprende la sua vecchia riga, ma come nuovo
arrivato: ruolo `member` (anche se prima era amministratore), `joined_at` di adesso, il nome scelto
ora, `left_at` e `removed_at` vuoti. Così uscire e rientrare non restituisce poteri, e non fa
diventare «il membro entrato per primo» chi è appena tornato.

**Le ricette condivise con la casa** valgono per **tutte le versioni** della ricetta, passate e
future, finché la condivisione resta. Nelle stanze invece si condivide una sola versione. La
differenza è voluta: in casa una ricetta si cucina per mesi, e chi la corregge vuole che la
correzione arrivi a tutti.

Cambiate (solo aggiunte, §9):

| Tabella | Cosa cambia |
|---|---|
| `pantries` | Nuova colonna `house_id`. `owner_principal_id` diventa facoltativa. Vincolo: **esattamente uno** dei due è pieno. Nuova colonna `created_by_principal_id`. |
| `shopping_lists` | Come sopra, più: `house_id` e `room_id` non possono essere pieni insieme. |
| `shopping_items` | Nuove colonne `checked_by_principal_id` e `created_by_principal_id`, per scrivere «spuntata da Giulia» e «aggiunta da Bianca». Nuova colonna `check_version`, che conta solo le spunte (§10.1). |
| `room_invites` | Nuove colonne `max_uses` (vuota = senza limite, come oggi), `uses` e `created_by_member_id` (facoltativa), per avere lo stesso modello di invito (§5). |
| `rooms` | Nuova colonna `house_id`, facoltativa: la stanza aperta da una casa (§3.2). |

Il calendario di #29 segue la stessa regola del padrone unico: `owner_principal_id` oppure
`house_id`, più l'autore di ogni pasto e la data in cui è stato cucinato. La forma dei pasti
(giorni, colazione, pranzo, merenda, cena, dolce) la decide `calendario.md` (#29).

**Perché «esattamente un padrone»** invece di un padrone più una casa facoltativa: oggi
`owner_principal_id` cancella a cascata. Se la dispensa di casa avesse ancora come padrone chi l'ha
creata, quando quella persona cancella l'account sparirebbe la dispensa di tutti. Con un solo
padrone, una dispensa di casa appartiene alla casa; chi l'ha creata è solo un'informazione
(`created_by`, che diventa vuota quando l'account sparisce).

**Cosa succede quando sparisce una persona.** Ogni nuovo riferimento a una persona dice cosa fare
se l'account viene cancellato: i campi «chi l'ha fatto» si svuotano, la sua partecipazione e i suoi
inviti spariscono. La tabella completa è nell'appendice (A.3).

**Limiti con più persone insieme.** I limiti (6 per casa, 5 case per persona, almeno un
amministratore) si controllano bloccando prima la casa e la persona, poi controllando, e solo alla
fine consumando l'invito. Se qualcosa non va, la transazione si annulla e l'invito non perde un
uso. Due amministratori che si tolgono il ruolo a vicenda nello stesso istante non lasciano la casa
senza amministratori: il secondo riceve «Resteresti senza nessuno che gestisce la casa». Dettagli
nell'appendice (A.4).

## 4. Cosa è di chi

| Cosa | Di chi | Come si condivide |
|---|---|---|
| **Ricette proprie** | Personali (private o pubbliche, come oggi) | Caso per caso: «Condividi con Casa Milano». In casa si leggono e si mettono nel calendario e nelle liste, ma le modifica solo chi le ha scritte. La condivisione vale per tutte le versioni (§3.4). Togliere la condivisione non rompe niente: calendario e liste mostrano il titolo salvato con «ricetta non più condivisa». |
| **Ricette importate** | Pubbliche per tutti (decisione del 18/12/2026) | Niente da fare: si vedono già. |
| **Preferite** | Personali | Non si condividono. Nei consigli di casa contano nei gusti (§7.2) senza che si sappia di chi sono. |
| **Allergie e cibi che non mangi** (#24) | Personali | Mai mostrate agli altri. Escludono le ricette nei consigli di casa e nei pasti di casa in cui quella persona è a tavola (§7.1). |
| **Vincoli degli ospiti a tavola** | Del pasto | Scritti a mano da un membro per chi mangia con la casa ma non ha un account (§7.3). |
| **Dispensa** | Caso per caso: personale o di casa | Una dispensa nasce personale o di casa. «Porta in casa» trasforma una propria dispensa in dispensa di casa; non si torna indietro da soli, ma chiunque in casa può farne una copia tra le proprie. |
| **Liste della spesa** | Caso per caso: personale o di casa | Si sceglie alla creazione («Per me» o «Per Casa Milano»). «Porta in casa» e «Copia tra le mie», come per la dispensa. La lista di una stanza resta della stanza. |
| **Calendario** | Uno personale per ogni persona, più uno per ogni casa | Il personale è privato. Quello di casa lo vedono e lo cambiano tutti i membri (§6.1). |
| **Storico** («Ho cucinato», giudizio, note) | Personale | Non si condivide. Se si cucina un pasto del calendario di casa, il calendario mostra «cucinato» (è un fatto della casa) e la dispensa di casa scala le quantità una volta sola (§10.4). Giudizio e note restano della persona che li ha scritti. |
| **Negozi e prezzi propri** | Personali | Vedi sotto. |

**Negozi propri in una lista di casa.** Bianca calcola una lista di casa col suo negozio
inserito a mano. Giulia vede il nome del negozio e i prezzi che la lista ha usato, salvati nel
calcolo, ma non il resto dei prezzi di quel negozio. Quando Giulia ricalcola la lista:

- se anche Giulia vede quel negozio (è pubblico, o è suo), resta;
- altrimenti la pagina le chiede di sceglierne uno. Nel frattempo i prezzi di un negozio che lei non
  vede sono **sconosciuti**, mai zero.

«Porta in casa» su una lista calcolata con un proprio negozio avvisa: «Chi è in casa vedrà il nome
del negozio e i prezzi usati in questa lista».

## 5. Inviti

### 5.1 Il link

Lo stesso schema delle stanze, che funziona:

- token da 192 bit nel frammento (`/casa/invito#<token>`); sul server solo lo SHA-256; la pagina lo
  toglie subito dalla barra degli indirizzi; anteprima e ingresso avvengono con `POST`;
- **scadenza**: 1 giorno, 7 giorni (default) o 30 giorni;
- **numero di usi**: 1 (default) fino a 5. Ogni ingresso riuscito conta un uso. «Uno solo» è il caso
  normale (un link per persona); «fino a 5» serve per una casa nuova da riempire in una volta;
- **revoca**: in «Gestisci la casa» c'è l'elenco dei link ancora validi: chi l'ha creato, quando,
  usi rimasti, scadenza. «Revoca» lo spegne subito. Il link in chiaro non si rivede (il server non
  lo conosce): se serve, se ne crea uno nuovo;
- se due persone usano insieme l'ultimo uso, una entra e l'altra legge «Questo invito non vale
  più». Se l'ingresso fallisce per un altro motivo (casa piena, nome già preso), l'uso non si
  consuma.

### 5.2 Chi può invitare

Gli amministratori sempre. Gli altri membri solo con l'interruttore «Anche gli altri possono
invitare» acceso. Un link fa entrare sempre come **membro**: amministratori si diventa solo per
nomina.

Un limite da sapere: **un link con più usi si può inoltrare**. L'interruttore decide chi crea i
link, non chi alla fine entra. Per questo:

- il default è un uso solo;
- «Gestisci la casa» mostra con quale link è entrato ognuno («Marco, entrato con il link di
  Giulia»), e un amministratore può sempre togliere chi non doveva entrare;
- quando l'interruttore si **spegne**, si revocano subito i link ancora validi creati da chi non è
  amministratore;
- quando un amministratore **perde il ruolo**, i suoi link restano solo se l'interruttore è acceso;
  altrimenti si revocano;
- quando chi ha creato un link **esce o viene tolto**, il link si revoca.

### 5.3 Chi entra e cosa vede

- **Serve un account.** Gli account li crea solo la proprietaria (PocketID). Un ospite che apre il
  link vede «Per entrare serve un account: chiedilo a chi ti ha invitato», con «Accedi». Il token
  resta nella scheda (`sessionStorage`, come fa già la pagina d'invito delle stanze) e non entra
  mai nell'indirizzo di ritorno dell'accesso, che viene salvato sul server. Dopo l'accesso la pagina
  ritrova il token e mostra l'anteprima.
- **L'anteprima risponde a tutti allo stesso modo**, con o senza account: nome della casa, chi
  invita, quante persone ci sono. L'unica differenza è per chi è già dentro: «Sei già in questa
  casa». Un link scaduto, revocato, esaurito o inesistente dà sempre la stessa risposta: «Questo
  invito non vale più».
- **Prima di entrare** l'anteprima dice cosa vuol dire entrare: «Condividerai dispensa, liste e
  calendario di casa. Gli altri non vedono le tue esigenze alimentari, ma chi vive con te può
  dedurle dalle ricette escluse. Quello che scrivi in casa resta alla casa anche se esci». Poi si
  sceglie il nome con cui farsi vedere.
- **Dopo**, chi entra vede tutto quello che è **della casa**, anche il passato: calendario dei
  giorni scorsi, liste archiviate, dispensa. È la memoria della casa. Non vede niente di personale
  degli altri: storico, preferite, allergie, liste e dispense personali.
- **Chi era stato tolto** non rientra con un link creato prima di essere tolto: legge «Questo
  invito non vale più», come per un link scaduto. Con un link nuovo sì. Così togliere qualcuno è
  una decisione che tiene, e riammetterlo è una decisione esplicita.

### 5.4 Le stanze con lo stesso modello

Gli inviti delle stanze prendono gli stessi campi (`max_uses`, `uses`, `created_by_member_id`) con
valori che non cambiano niente: senza limite di usi, solo l'host crea i link, scadenza con la
stanza. **Un link di stanza già distribuito continua a far entrare quante persone vuole**: il
controllo degli usi salta i link senza limite (appendice A.2).

Il codice di token, anteprima, uso e revoca diventa uno solo (`apps/api/src/sharing/`), usato da
tutte e due. Una differenza resta, ed è voluta: nelle stanze chi è stato tolto e riprova riceve 403
con un messaggio chiaro, come oggi (è una serata, e serve capire cosa succede); nelle case riceve
la stessa risposta di un link che non vale più. Il codice comune riceve il comportamento da chi lo
usa.

## 6. Usare, uscire, togliere

### 6.1 Chi cambia cosa dentro la casa

Deciso: **dentro la casa tutti i membri cambiano tutto** quello che è della casa: righe della
dispensa, liste, pasti del calendario. È una casa, non una stanza con un host. Per non perdere il
filo:

- ogni pasto del calendario e ogni riga aggiunta a mano dice chi l'ha messa;
- ogni spunta dice chi l'ha fatta;
- gli eventi della dispensa (acquisti, consumi) dicono già chi li ha fatti;
- **eliminare una lista la archivia** (`list_status = archived` c'è già). Solo un amministratore o
  chi l'ha creata la elimina per sempre;
- eliminare un pasto del calendario si annulla per qualche secondo («Annulla»), come le altre azioni
  rapide.

L'alternativa «solo chi l'ha creato modifica» è più rigida, e in una casa di due persone diventa
fastidiosa (lui non può spostare la cena che ho messo io). Per questo è stata scartata
(decisione 2).

### 6.2 Uscire

Chi esce:

- **perde l'accesso subito**: tutto della casa gli risponde 404, anche i link che aveva salvato;
- **tiene tutto il personale**: storico, preferite, ricette, liste e dispense proprie;
- prima di uscire gli si propone «Copia tra le mie» per le liste aperte e la dispensa di casa
  (**copie**: la casa non perde niente);
- **le sue liste personali che usavano la dispensa di casa** la perdono: restano liste normali, senza
  dispensa, con la riga «Calcolata con la dispensa di una casa da cui sei uscita: ricalcolala con
  una delle tue». Senza questo passaggio, il ricalcolo successivo andrebbe in errore;
- quello che ha scritto in casa resta alla casa: i pasti che ha messo, le righe che ha aggiunto.
  Sotto il suo nome compare «non è più in casa»;
- le sue ricette condivise con la casa smettono di essere condivise. Nel calendario e nelle liste
  resta il titolo con «ricetta non più condivisa»; un ricalcolo tiene quelle righe com'erano,
  senza errori;
- i suoi link d'invito ancora validi si revocano.

### 6.3 Togliere qualcuno, e quando se ne va l'amministratore

- **Togliere** spetta agli amministratori. Per chi viene tolto è come uscire, ma senza la proposta
  di copia: perde l'accesso subito.
- **Esce un amministratore e ce ne sono altri**: niente di speciale.
- **Esce l'ultimo amministratore** con la sua azione: prima di uscire sceglie chi gestisce la casa
  dopo di lui («Chi gestisce la casa dopo di te?»). Se in casa ci sono altre persone, non può
  uscire senza scegliere.
- **L'ultimo amministratore sparisce senza scegliere** (account cancellato, o pulizia degli account
  inattivi dopo 730 giorni): la casa continua. La gestisce il membro attivo entrato per primo (§3.1),
  senza che nessun codice debba girare al momento della cancellazione.
- **Esce l'ultima persona**: «Sei l'ultima persona: uscendo elimini la casa con dispensa, liste e
  calendario». Prima propone le copie. Se l'ultima persona sparisce senza passare da qui (account
  cancellato), la casa rimasta vuota la cancella la pulizia notturna.
- **Eliminare la casa** (solo un amministratore) cancella dispense, liste, calendario, inviti e
  membri della casa. Lo storico personale di ognuno resta.

Oggi in una stanza l'host che esce chiude la stanza (spec §14.2). Per le case non va bene: una casa
non deve chiudersi perché la persona che l'ha creata trasloca.

### 6.4 Cancellare i propri dati ed esportarli

- `DELETE /me/data` cancella il personale e le proprie partecipazioni alle case, a cascata come
  oggi. **Quello che la persona ha scritto in casa resta alla casa**: i pasti che ha messo, le righe
  e le note che ha aggiunto. Diventano «scritto da una persona che non è più in casa» (decisione 8), e la pagina Privacy
  deve dirlo con parole semplici. **I commenti sui pasti no**: si cancellano con l'account, perché
  sono messaggi personali e la casa non ne ha bisogno (`calendario.md` §7.5, 20/12/2026).
- `/me/export` aggiunge le case di cui si è membri. Per ogni casa: il nome, il proprio
  nome in casa, il proprio ruolo e **solo le righe scritte dalla persona** (pasti, righe aggiunte,
  spunte, note), non l'intera dispensa o le liste della casa. Mai niente di personale degli altri.
  Anche questo è nella decisione 8.
- La fusione ospite → account (`mergePrincipalInto`) non cambia: un ospite non può essere in una
  casa, quindi non c'è niente di casa da fondere.

## 7. Privacy

### 7.1 Le allergie degli altri

Nei consigli di casa e nei pasti del calendario di casa contano i **vincoli rigidi di chi mangia**,
uniti, come oggi nelle stanze (`unionConstraints`). Nei consigli di casa fuori dal calendario
contano tutti i membri attivi.

- Un pasto del calendario ha «A tavola»: di default tutti i membri, e si può togliere qualcuno
  («stasera Giulia non c'è»). Contano solo i vincoli di chi è a tavola.
- Il server calcola l'unione e la usa come filtro rigido: **una ricetta che viola il vincolo di
  qualcuno a tavola non viene mai proposta**.
- **Cosa si vede**: solo «Esclusa per le esigenze di chi è a tavola», mai quale ingrediente né di
  chi. I vincoli degli altri non arrivano mai al browser.
- Se qualcuno mette a mano nel calendario una ricetta che viola un vincolo di chi è a tavola, e a
  tavola ci sono **almeno altre due persone oltre a chi guarda**, compare un avviso senza
  dettagli: «Qualcuno a tavola non può mangiarla». Non si blocca: si può togliere qualcuno da «A
  tavola» o cambiare ricetta. Con meno persone a tavola l'avviso non compare, perché indicherebbe
  una persona precisa. Chi ha il vincolo vede sempre il dettaglio suo, come in #24 («Contiene:
  arachidi»).
- Ognuno, se vuole, può accendere nelle Impostazioni «In casa, gli altri possono vedere le mie
  esigenze». È spento di default.

**Quello che il filtro non può nascondere.** Il filtro deve funzionare, e quindi lascia tracce:

- in una casa di due persone, se una ricetta con le arachidi viene esclusa e io non sono allergica,
  capisco che lo è l'altra;
- con «A tavola» chiunque in casa può fare prove: lasciare a tavola solo Giulia e guardare quali
  ricette spariscono. Con abbastanza prove si ricava l'elenco preciso delle sue esigenze.

Non si può impedire senza rendere il filtro inaffidabile, e un filtro inaffidabile sulle allergie è
peggio. Deciso (decisione 6):

- **lo diciamo chiaramente**, nell'anteprima dell'invito (§5.3) e nelle Impostazioni accanto alle
  allergie, con l'interruttore personale per mostrarle agli altri;
- **rendiamo le prove più difficili**: l'avviso «Qualcuno a tavola non può mangiarla» compare solo
  con almeno altre due persone a tavola oltre a chi guarda. Questo riduce le deduzioni casuali, ma
  non le prove fatte apposta: le ricette escluse continuano a non comparire nei consigli, ed è
  giusto così.

### 7.2 Gusti e storico

- Lo storico resta personale. I consigli di casa usano il profilo dei gusti di ognuno solo dentro
  la formula di gruppo del motore unico dei consigli: è l'issue #39, il cui documento
  (`docs/algoritmi/consigli.md`) non è ancora scritto.
- La frase che spiega una proposta non nomina mai il giudizio di una persona: «piace a tutti e
  due» va bene, «Giulia l'ha segnata "non rifarei"» no.
- «Cucinato» nel calendario di casa è visibile (è un fatto della casa); giudizio e note no.

### 7.3 Gli ospiti a tavola

A un pasto di casa si possono aggiungere persone senza account («stasera viene Luca, è celiaco»),
con le loro esigenze scritte a mano, come i «commensali non votanti» delle stanze. Sono dati sulla
salute di persone che non hanno accettato niente: vanno tenuti al minimo.

Deciso (decisione 7):

- si scrive un nome facoltativo e le esigenze, scelte dall'elenco di #24 (niente testo libero sulla
  salute);
- le esigenze di un ospite le vede in chiaro solo il membro che le ha scritte; gli altri vedono
  «Luca (ospite)» e l'effetto sul filtro, come per i membri;
- si cancellano da sole **7 giorni dopo la data del pasto**: resta «Luca (ospite)» senza esigenze.
  Si cancellano subito se si toglie l'ospite; se si elimina il pasto, quando non si può più
  annullare (la pulizia della notte dopo i 10 minuti di «Annulla», `calendario.md` A.7).

### 7.4 Dispensa e prezzi

- Una lista di casa usa solo dispense di quella casa (o nessuna). Una lista personale può usare la
  propria dispensa o quella di una propria casa. Così una lista di casa non mostra mai a Giulia che
  cosa c'è nella dispensa personale di Bianca.
- Condividere in una stanza dalla dispensa di casa resta una copia delle righe scelte, come oggi
  (`room_shared_items`). Lo può fare qualunque membro della casa.
- Negozi e prezzi propri: §4.

## 8. Autorizzazione

Le regole di `AGENTS.md` restano tutte, e si estendono così:

1. **Tutte le rotte di casa chiedono un account** (`requireAccount`): 401 senza sessione, 403
   `ACCOUNT_REQUIRED` agli ospiti. Il controllo avviene prima di guardare l'id, quindi non rivela
   niente.
2. **La persona viene sempre dalla sessione.** Un id di casa nel corpo o nel percorso si accetta
   solo se chi chiama ne è membro attivo; altrimenti 404.
3. **Un solo controllo d'accesso per le case**, come `access()` delle stanze: restituisce la casa e
   la partecipazione attiva, con il ruolo effettivo (compreso «gestisce la casa perché è entrato per
   primo», §3.1), oppure 404. Estraneo, ex membro, persona tolta e id malformato ricevono tutti la
   stessa risposta.
4. **Un solo filtro per «posso vedere questa riga»**, usato in ogni query di dispense, liste e
   calendario al posto di «il padrone sono io»: la riga è mia, oppure è di una casa in cui sono
   attivo. Per le liste resta anche la regola di oggi: **una lista di stanza non passa mai da qui**
   (altrimenti l'host vedrebbe e cambierebbe la lista della stanza come se fosse sua). La query e
   l'elenco dei punti del codice da cambiare sono nell'appendice (A.1).
5. **I ruoli si leggono dalla partecipazione, mai dal browser.** Un membro che prova un'azione da
   amministratore riceve 403 (vede già la casa, quindi non c'è niente da nascondere). Un estraneo
   riceve 404 anche sulle azioni da amministratore.
6. **I riferimenti incrociati si controllano.** La dispensa di una lista di casa deve essere di
   quella casa; una ricetta privata nel calendario di casa deve essere condivisa con la casa; una
   riga deve appartenere alla lista del percorso. Se il controllo fallisce: 404.
7. **Le versioni non autorizzano niente** (spec §21.6). Un aggiornamento «solo se la versione è
   ancora questa» comprende anche il filtro d'accesso. Se non aggiorna niente, si distingue tra
   conflitto (409) e assenza (404) senza rivelare dati.
8. **I link non danno poteri.** Un token di invito fa entrare come membro e basta.

## 9. Migrazione senza perdere niente

Segue la spec §19.8: prima un'aggiunta compatibile, poi il riempimento dei dati, poi il codice
nuovo, ed eventuali rimozioni solo in un rilascio successivo. Qui non ne serve nessuna.

### 9.1 Una migrazione, solo aggiunte

Si genera con `pnpm db:generate --name houses`. drizzle-kit genera solo le modifiche dello schema:
**il riempimento dei dati va aggiunto a mano al file SQL prima che venga mai applicato**, come per
la `0008`, oppure va in una migrazione a parte creata con `--custom`. In tutti e due i casi il file
si scrive una volta e non si tocca più dopo essere stato applicato.

1. Crea `houses`, `house_members`, `house_invites`, `house_recipe_shares` e i loro tipi
   (`house_member_role`, `house_member_state`). Sono tipi **nuovi**, quindi niente
   `ALTER TYPE … ADD VALUE`, il problema che ha costretto a riscrivere la `0008` (il migratore
   applica tutto in una transazione).
2. `pantries` e `shopping_lists`: aggiunge `house_id` e `created_by_principal_id`, vuote; riempie
   `created_by_principal_id` con il padrone (si può ripetere senza effetti); toglie l'obbligo da
   `owner_principal_id` e aggiunge il vincolo «esattamente un padrone». Tutte le righe di oggi lo
   rispettano: hanno un padrone e nessuna casa.
3. `shopping_lists`: vincolo «non casa e stanza insieme» (oggi nessuna lista ha una casa).
4. `shopping_items`: aggiunge `checked_by_principal_id`, `created_by_principal_id` (vuote) e
   `check_version` (0). Le spunte vecchie restano spunte, senza nome.
5. `room_invites`: aggiunge `max_uses` (vuota = senza limite), `uses` (0) e `created_by_member_id`
   (facoltativa, riempita con il membro host della stanza dove c'è). I link già distribuiti
   continuano a funzionare come prima. Gli usi si contano da qui in avanti: quelli passati non si
   possono ricostruire, e non serve, perché senza limite non contano.
6. `rooms`: aggiunge `house_id`, vuota.
7. Indici per il filtro d'accesso e per le liste per casa (appendice A.3).

Cosa fare quando sparisce una persona o una casa, per ogni colonna nuova: appendice A.3.

### 9.2 Cosa succede alle tabelle di oggi

| Tabella | Dopo la migrazione |
|---|---|
| `rooms` | Uguali, con `house_id` vuota. Nessuna stanza diventa una casa: le stanze durano 72 ore, accettano ospiti e servono a scegliere una cena, non a vivere insieme. Da una stanza aperta chi ha un account potrà fare «Fate una casa con queste persone?», che crea la casa e mostra un link: è un'azione, non una migrazione. |
| `room_invites` | Uguali più tre campi che non cambiano il comportamento. |
| `room_members` | Uguali. |
| `room_shared_items` | Uguali. L'unica differenza nel codice: si può condividere anche da una dispensa di casa, se se ne è membri. |
| `room_recipe_shares` | Uguali. |
| `pantries` | Tutte personali come prima. Diventano di casa solo con «Porta in casa», fatto dal padrone. |
| `shopping_lists` | Tutte personali o di stanza come prima. |

### 9.3 Il codice dopo la migrazione

- Le query passano da «il padrone sono io» al filtro del §8. Per le righe senza casa il risultato
  è identico a oggi: lo dimostrano i test di accesso esistenti (`apps/api/test/access.test.ts`),
  che devono restare verdi senza modifiche. L'elenco dei punti da cambiare è nell'appendice A.1.
- `owner_principal_id` facoltativa cambia i tipi in alcuni punti. Per esempio `loadListWhere` oggi
  usa il padrone della lista per i nomi dei negozi e per la dispensa: per una lista di casa vale la
  regola del §4 (negozi propri in una lista di casa).
- La fusione ospite → account riscrive in modo generico tutte le chiavi verso `principals`: le
  colonne nuove `*_by_principal_id` ci rientrano da sole.
- La pulizia notturna (`apps/api/src/jobs/retention.ts`) aggiunge tre cose: le case senza nessun
  membro attivo, gli inviti di casa scaduti o revocati da più di 30 giorni, le esigenze degli
  ospiti a tavola 7 giorni dopo il pasto (§7.3).

### 9.4 Come si prova, e il backup

- Un test di migrazione come `apps/api/test/migration-public.test.ts`: database fermo alla
  migrazione precedente, con dati sintetici (dispense, liste, stanze aperte con inviti); si applica
  la nuova e si controlla che i conteggi siano identici, che ogni riga abbia lo stesso padrone, che
  un link di stanza vecchio faccia ancora entrare **due** persone diverse, e che una seconda
  esecuzione del riempimento non cambi niente.
- **Backup subito prima del rilascio: lo fa Bianca.** Gli agenti non hanno accesso alla produzione.
  Su Drago Nero il `pg_dump` notturno (01:30) lo fa la macchina, non `compose.prod.yml`
  (`docs/deploy.md`); uno a mano si fa con `sudo -u bohfame dragonero-app bohfame backup`. `ops.js`
  non ha un comando di backup.

## 10. Insieme nello stesso momento

### 10.1 Due persone al supermercato

Bianca e Giulia spuntano la stessa lista di casa, in corsie diverse.

- **Spunte**: si manda il valore (`checked: true/false`), come oggi. Se tutte e due spuntano il
  latte, la seconda spunta non fa niente e va bene. Se una spunta e l'altra toglie la spunta, vince
  l'ultima: tutte e due erano intenzioni valide, e la riga mostra «spuntata da Giulia alle 18:42»,
  così si capisce cosa è successo.
- **Le spunte non toccano più la versione della riga.** Hanno un loro contatore (`check_version`).
  Oggi invece una spunta alza la versione, e chi sta scrivendo il prezzo pagato sulla stessa riga
  riceve un conflitto inutile. È un piccolo cambiamento anche per le liste personali e di stanza,
  da fare insieme.
- **Il resto di una riga** (nome, quantità, nota, prezzo pagato) chiede la versione. Se intanto è
  cambiata: 409, la riga si ricarica e la modifica si rifà («Giulia ha appena cambiato questa
  riga»).
- **Cambiamenti alla struttura** (ricalcolo dalle ricette, porzioni) usano la versione della lista,
  come oggi (spec §15.3). Una spunta non cambia la versione della lista, così non blocca un
  ricalcolo in corso e viceversa (spec §21.4).
- **Due righe diverse non si bloccano mai** a vicenda.

### 10.2 Aggiornamenti: polling adesso, SSE dopo se serve

Tre parole tecniche, in breve:

- **polling**: la pagina chiede al server «è cambiato qualcosa?» ogni pochi secondi;
- **ETag**: un'impronta della risposta. Se la pagina manda l'impronta che ha già e niente è
  cambiato, il server risponde «uguale» (304) senza rimandare i dati;
- **SSE**: il server tiene aperta una connessione e avvisa lui la pagina quando qualcosa cambia.
  Per avvisare tutte le copie dell'API servirebbe un sistema di avvisi dentro Postgres
  (`LISTEN/NOTIFY`).

**Deciso: polling** (decisione 12), come oggi per le stanze, esteso alle cose di casa.

- La lista di casa aperta chiede ogni 4 s. La `GET` della lista prende un ETag (oggi ce l'ha solo
  `GET /rooms/:id`), così se non è cambiato niente la risposta è di poche centinaia di byte.
  Calendario e dispensa di casa ogni 15 s, perché cambiano meno.
- Solo con la scheda visibile; al ritorno un aggiornamento subito; dopo gli errori il ritardo cresce
  fino a 30 s. È tutto già fatto con TanStack Query per le stanze.
- Le liste personali restano come oggi, senza aggiornamento automatico: sono di una persona sola.

Perché non subito SSE:

- con 2–6 persone il polling costa pochissimo, e quattro secondi in corsia bastano;
- SSE vuol dire connessioni lunghe dietro nginx, che è della macchina e non di questo repo (servirebbe
  una modifica alla macchina), più gli avvisi in Postgres;
- sul telefono le connessioni lunghe cadono spesso: il polling servirebbe comunque come riserva.

Come restare pronti: se un giorno passiamo a SSE, l'avviso dirà solo «la lista X è cambiata», e la
pagina rifarà la stessa richiesta di oggi. Cambierebbe solo chi dà il via al ricaricamento.

### 10.3 Senza rete

In un supermercato interrato la rete va e viene. Il comportamento, entro i limiti della spec (§15.5:
niente service worker né app installabile, §3.2):

- le spunte fatte senza rete restano **in una coda** nella pagina, e in `sessionStorage`, così
  sopravvivono a un ricaricamento della scheda fatto per sbaglio. La riga mostra «non ancora
  salvata»;
- la coda tiene **una sola voce per riga**: lo stato voluto più recente, più il contatore delle
  spunte che si vedeva **prima della prima modifica senza rete**. Spuntare e togliere la spunta tre
  volte in cantina manda una richiesta sola;
- al ritorno della rete le voci si inviano. Il server:
  - se la riga è già nello stato voluto, risponde «fatto» e basta;
  - se dalla prima modifica senza rete nessuno ha toccato la spunta, la applica;
  - altrimenti tiene lo stato che c'è, e la pagina lo dice: «Mentre eri senza rete Giulia ha tolto
    la spunta al latte». Online vince l'ultima spunta; da offline vince chi era online;
- **una spunta vale per la quantità che si vedeva** (issue #130), con la rete o senza: se intanto la
  riga chiede altro, il server non la salva e la pagina dice com'era e com'è, rilegge la lista e
  offre «Spunta di nuovo». Le altre spunte in coda restano. Togliere una spunta riesce sempre;
- tutto questo la pagina lo dice **dentro la riga**, una frase per riga; se la riga non c'è più, lo
  dice dov'era, finché la persona non l'ha letto;
- la coda appartiene a una persona e a una lista: si svuota quando si esce dall'account o quando
  la lista risponde 404 (per esempio perché si è usciti dalla casa);
- chiusa la scheda, la coda non salvata si perde. Se ci sono spunte in coda, la pagina avvisa
  prima di chiudere. Non promettiamo la lista offline dopo la chiusura (spec §15.5).

### 10.4 Calendario, dispensa e «Ho cucinato»

- Ogni pasto del calendario ha la sua versione: due persone che cambiano pasti diversi non si
  disturbano; sullo stesso pasto la seconda riceve 409 e vede cosa ha messo l'altra.
- **«Ho cucinato» su un pasto di casa.** Oggi l'identificativo dell'operazione nasce nel browser:
  se Bianca e Giulia premono «Ho cucinato» sulla stessa cena da due telefoni, la dispensa scala due
  volte. Per un pasto di casa l'operazione prende invece l'identità **del pasto**: il primo «Ho
  cucinato» segna il pasto come cucinato e scala la dispensa; il secondo trova il pasto già
  cucinato, non scala niente e registra solo lo storico personale di chi l'ha premuto (giudizio,
  note). La pagina gli dice: «Bianca l'ha già segnato: la dispensa è già aggiornata».
- Fuori dal calendario, «Ho cucinato» resta com'è oggi.

## 11. Scenari

**Due coinquiline.** Bianca crea «Casa Milano» e porta in casa la sua dispensa «Casa». Crea un link
da un uso, valido 7 giorni, e lo manda a Giulia, che ha un account. Giulia lo apre, legge cosa si
condivide, sceglie «Giulia» ed entra. Vede la dispensa e il calendario. Domenica mettono i pasti
della settimana e ne esce una lista di casa. Al supermercato spuntano insieme (§10.1). Le allergie
di Giulia tolgono dai consigli le ricette con le arachidi, ma Bianca vede solo «Esclusa per le
esigenze di chi è a tavola». Martedì sera cucina Giulia e preme «Ho cucinato»: la dispensa scala una
volta sola, anche se poi lo preme anche Bianca.

**Una coppia che non vive insieme.** Creano «Noi due» solo per calendario e lista del weekend. Le
dispense restano personali: nessuno deve portarne una in casa.

**Amici che scelgono la cena.** Bianca apre una stanza come oggi, gli amici entrano anche da ospiti
e votano. Se la stanza è stata aperta da «Casa Milano», alla fine Bianca può mettere il piatto
scelto nel calendario di casa o nella lista di casa. Gli amici non vedono niente della casa, neanche
il nome.

**Un amico celiaco a cena.** Nel pasto di sabato Giulia aggiunge «Luca (ospite)» e segna «senza
glutine». Le proposte per quella cena lo rispettano. Bianca vede «Luca (ospite)», non le sue
esigenze. Una settimana dopo le esigenze di Luca si cancellano da sole.

**Qualcuno se ne va.** Giulia trasloca. Prima di uscire copia la lista aperta tra le sue. Esce e
non vede più niente di Casa Milano. La sua lista personale che usava la dispensa di casa resta, ma
senza dispensa. I pasti che aveva messo restano, con «Giulia (non è più in casa)». Bianca resta, ed
è ancora amministratrice.

**Se ne va chi ha creato la casa.** Bianca trasloca e Giulia resta. Uscendo, Bianca deve scegliere
chi gestisce la casa: sceglie Giulia, che diventa amministratrice. La casa continua senza perdere
niente.

**L'amministratrice sparisce.** In «Casa di mamma» l'unica amministratrice è la mamma, che non usa
più il sito: dopo due anni la pulizia cancella il suo account. La casa resta, e la gestisce chi era
entrato per primo dopo di lei.

**Due case.** Bianca è in «Casa Milano» e in «Casa di mamma». In Dispensa sceglie in alto quale
guardare. Il latte di Milano non conta per la cena dai genitori.

## 12. Test di autorizzazione

Chi prova:

- **amministratore**: membro attivo con ruolo `admin`;
- **gestore implicito**: il membro entrato per primo in una casa senza amministratori attivi; deve
  comportarsi come un amministratore;
- **membro**: membro attivo con ruolo `member`;
- **ex membro**: uscito (`left`);
- **tolto**: tolto da un amministratore (`removed`);
- **estraneo**: un account che non è nella casa;
- **ospite**: una sessione senza account;
- **senza sessione**.

Risposte attese, per ogni famiglia di rotte:

| Rotta | Amministratore | Membro | Ex membro, tolto, estraneo | Ospite | Senza sessione |
|---|---|---|---|---|---|
| Leggere la casa e i membri | 200 | 200 | 404 | 403 | 401 |
| Leggere gli inviti attivi | 200 | 200 se può invitare (solo i suoi), altrimenti 403 | 404 | 403 | 401 |
| Rinominare, impostazioni, eliminare la casa | 200/204 | 403 | 404 | 403 | 401 |
| Creare un invito | 201 | 201 se `membersCanInvite`, altrimenti 403 | 404 | 403 | 401 |
| Revocare un invito | 204 | 204 per i link che ha creato, altrimenti 403 | 404 | 403 | 401 |
| Anteprima invito valido | 200, «sei già dentro» | 200, «sei già dentro» | 200 (l'estraneo è chi deve entrare); tolto con link vecchio: 404 | 200, «serve un account» | 200, «serve un account» |
| Entrare con un invito valido | 200 senza usare il link | 200 senza usare il link | 200; tolto con link vecchio: 404 | 403 | 401 |
| Togliere un membro, nominare o togliere amministratori | 200 (409 se resterebbero zero amministratori) | 403 | 404 | 403 | 401 |
| Uscire | 200 (409 se è l'ultimo amministratore e non sceglie chi gestisce dopo) | 200 | 404 | 403 | 401 |
| Dispensa di casa: leggere, cambiare lotti, «Ho cucinato» | 200 | 200 | 404 | 403 | 401 |
| «Porta in casa» una propria dispensa o lista | 200 | 200 | 404 | 403 | 401 |
| «Porta in casa» la dispensa o lista di un altro | 404 | 404 | 404 | 403 | 401 |
| «Copia tra le mie» una dispensa o lista di casa | 201 | 201 | 404 | 403 | 401 |
| Liste di casa: leggere, spuntare, righe, ricalcolo, archiviare | 200 | 200 | 404 | 403 | 401 |
| Liste di casa: eliminare per sempre | 204 | 204 se l'ha creata, altrimenti 403 | 404 | 403 | 401 |
| Calendario di casa: leggere e cambiare | 200 | 200 | 404 | 403 | 401 |
| Condividere con la casa una propria ricetta privata | 200 | 200 | 404 | 403 | 401 |
| Condividere con la casa la ricetta privata di un altro | 404 | 404 | 404 | 403 | 401 |
| Togliere la condivisione di una ricetta | 204 | 204 se è sua, altrimenti 403 | 404 | 403 | 401 |
| Leggere una ricetta privata condivisa con la casa | 200 | 200 | 404 | 404 | 404 |
| Ponte (dopo #29): mettere il piatto di una stanza nella casa | 200 se è host della stanza | 200 se è host della stanza, 403 se non lo è | 404 | 403 | 401 |
| Liste e dispense personali di un altro membro | 404 | 404 | 404 | 403 | 401 |
| La lista di una stanza dalle rotte delle liste personali o di casa | 404 | 404 | 404 | 403 | 401 |

La ricetta condivisa si legge da `GET /recipes/:id`, che risponde anche a ospiti e visitatori per le
ricette pubbliche: per chi non è in casa una ricetta privata non esiste, quindi 404 come ogni altra
ricetta privata (`decisions.md`, «Calendario, passo 2»).

Altri casi, da provare uno per uno:

- **Id malformato** su ogni rotta: 404, mai 400 o 500.
- **Id di un'altra casa** nel percorso o nel corpo (la dispensa di Casa B in una lista di Casa A, la
  riga di un'altra lista, un pasto di un altro calendario): 404.
- **Ex membro con un link salvato** a una lista o a un pasto: 404 dal momento in cui esce, anche a
  pagina aperta (la richiesta successiva risponde 404, la pagina lo dice e svuota la coda delle
  spunte).
- **Amministratore che esce e rientra**: rientra come membro, e le azioni da amministratore gli
  rispondono 403.
- **Gestore implicito**: l'unico amministratore cancella i suoi dati (`DELETE /me/data`), oppure lo
  cancella la pulizia (`runRetention` con l'account scaduto). In tutti e due i casi il membro entrato
  per primo può togliere persone e creare inviti.
- **Account cancellato**: una persona che ha spuntato righe, aggiunto righe, messo pasti e creato
  inviti cancella i suoi dati. Le righe e i pasti restano senza autore, i suoi inviti spariscono, la
  casa e le sue liste restano intatte. I suoi commenti sui pasti spariscono (`calendario.md` §7.5).
- **Corse**:
  - due ingressi sull'ultimo uso di un link: uno solo entra;
  - un ingresso sul settimo posto: 409 «la casa è piena», e il link non perde l'uso;
  - un link di stanza vecchio, senza limite, fa entrare due persone diverse;
  - due amministratori che si tolgono il ruolo a vicenda nello stesso momento: resta almeno un
    amministratore;
  - due spunte opposte sulla stessa riga: vince l'ultima, nessun errore;
  - una spunta e un prezzo pagato sulla stessa riga: tutti e due vanno a buon fine;
  - due «Ho cucinato» sullo stesso pasto di casa da due persone: la dispensa scala una volta, e
    nascono due voci di storico personali.
- **Privacy**: le risposte di casa, calendario e consigli non contengono mai i vincoli degli altri
  membri, né quelli degli ospiti a tavola scritti da altri. Il test cerca nel JSON gli id degli
  ingredienti esclusi da un altro. L'avviso «Qualcuno a tavola non può mangiarla» compare con
  almeno altre due persone a tavola oltre a chi guarda, e non compare con una sola. La risposta
  di una stanza aperta da una casa non contiene id né
  nome della casa, tranne per l'host.
- **Ospite → account**: un ospite che accede dopo aver aperto un invito entra nella casa con il suo
  account, e nessuna riga di casa resta all'ospite.
- **Una tabella che si controlla da sola**: un test elenca tutte le rotte registrate che prendono un
  id di casa, dispensa, lista o pasto, nel percorso o nel corpo, e fallisce se una non compare
  nella matrice. Così una rotta nuova non può nascere senza i suoi test di accesso.

Tutti con dati sintetici, nei test API con Postgres vero (`pnpm test`).

## 13. Ordine di lavoro proposto

1. Migrazione e test di migrazione (§9), senza interfaccia.
2. Case, membri, inviti: API, matrice di accesso (§12), pagina «Casa» con invito e uscita.
3. Dispense e liste di casa: il filtro del §8, «Porta in casa», «Copia tra le mie», spunte con
   nome e contatore proprio, coda offline.
4. Il calendario di #29 sopra a tutto questo, con «Ho cucinato» per pasto e la spesa della
   settimana di #40.
5. Dopo il calendario, il ponte dalla stanza alla casa (§3.2).

Ogni passo è una PR, con la voce in `docs/decisions.md` e la tabella delle tappe del `README.md`
aggiornata.

## 14. Decisioni

Le 13 domande aperte di questo documento. La proprietaria le ha affidate all'agente («prendi le
risolvi tutte quante»), che le ha decise così. Ognuna si può cambiare: basta dirlo, e il documento
si aggiorna prima del codice.

1. **Più case per persona?** Sì, fino a 5 case per persona, con un selettore in alto in Dispensa, Lista e Calendario (§3.3). Le scorte di case diverse non si sommano mai.
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
2. **Il calendario di casa: chi lo modifica?** Tutti i membri. Ogni pasto dice chi l'ha messo, e un'eliminazione si annulla con «Annulla» (§6.1).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
3. **Chi crea gli inviti?** Gli amministratori. L'interruttore «Anche gli altri possono invitare» è spento di default. I link valgono per un uso solo di default, perché quelli con più usi si possono inoltrare (§5.2).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
4. **Gli amministratori sono tutti uguali?** Sì, anche chi ha creato la casa: un amministratore può togliere il ruolo o la casa a un altro. Non si resta mai a zero amministratori (§3.1).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
5. **Chi entra vede il passato della casa?** Sì: calendario dei giorni scorsi, liste archiviate, dispensa. Mai il personale degli altri (§5.3).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
6. **Allergie in casa:** Lo diciamo chiaramente all'ingresso e accanto alle allergie, con un interruttore personale per mostrarle agli altri. In più l'avviso «Qualcuno a tavola non può mangiarla» compare solo con almeno altre due persone a tavola oltre a chi guarda, per rendere più difficili le deduzioni (§7.1).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
7. **Ospiti a tavola:** Le esigenze scritte a mano per chi non ha un account le vede solo chi le ha scritte, e si cancellano 7 giorni dopo il pasto (§7.3).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
8. **Chi cancella l'account:** Quello che ha scritto in casa resta alla casa, senza il suo nome, e la pagina Privacy lo dice. La sua esportazione contiene solo le righe di casa scritte da lui (§6.4). Eccezione del 20/12/2026: i commenti sui pasti si cancellano con l'account (`calendario.md` §7.5).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
9. **Portare in casa dispense e liste:** Sì, con «Porta in casa». Indietro solo copiandole (§4).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
10. **Quante persone al massimo in una casa?** 6, configurabile come i 12 delle stanze.
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
11. **L'ultima persona che esce:** La casa si elimina subito, dopo una conferma e la proposta di copiare liste e dispensa (§6.3).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
12. **Aggiornamenti:** Polling ogni 4 s sulla lista di casa aperta; SSE solo se un giorno servisse (§10.2).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
13. **Ponte gruppo → casa:** Dopo il calendario (#29), non nella prima versione. Fino ad allora il piatto scelto in una stanza si copia a mano nella lista di casa (§3.2).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*

## Appendice: per chi scrive il codice

### A.1 Il filtro d'accesso e dove va messo

Liste (la condizione `room_id IS NULL` resta, come in `ownedList` oggi):

~~~text
room_id IS NULL
AND (owner_principal_id = :me
     OR house_id IN (SELECT house_id FROM house_members
                     WHERE principal_id = :me AND state = 'active'))
~~~

Dispense e calendario: la stessa condizione senza `room_id`.

Punti che oggi filtrano per padrone e devono passare al filtro (righe di `ddc2f5a`):

- `apps/api/src/routes/pantries.ts:37` (`owned`) e `:189` (elenco delle dispense);
- `apps/api/src/lists/service.ts:141` (`ownedList`), `:181` (nome della dispensa in `loadListWhere`),
  `:230` (`listSummaries`);
- `apps/api/src/routes/lists.ts:111` (eliminazione della lista);
- `apps/api/src/routes/cooking.ts:177` e `:202` (dispensa in «Ho cucinato»);
- `apps/api/src/pricing/quote-service.ts:167` (`loadPantryLots`);
- `apps/api/src/routes/session.ts:73` (esportazione, che però resta limitata a quanto deciso nella
  decisione 8).

Ruolo effettivo in `houseAccess`: `admin` se la riga è `admin`; altrimenti `admin` se nella casa non
c'è nessun amministratore attivo e questa è la partecipazione attiva con `joined_at` più vecchio
(a pari data, l'id più piccolo).

### A.2 Uso degli inviti

~~~text
UPDATE <house_invites | room_invites> SET uses = uses + 1
WHERE token_hash = :hash AND revoked_at IS NULL AND expires_at > now()
  AND (max_uses IS NULL OR uses < max_uses)
RETURNING <house_id | room_id>
~~~

Si esegue **per ultima**, dopo i lock e i controlli (A.4), nella stessa transazione.

Rientro di una persona tolta (solo case): l'invito vale se `invite.created_at > member.removed_at`.

Rientro in generale: sulla riga esistente `role = 'member'`, `state = 'active'`,
`joined_at = now()`, `display_name` nuovo, `left_at = NULL`, `removed_at = NULL`.

### A.3 Colonne nuove, chiavi e indici

| Colonna | Riferisce | Se sparisce il riferito |
|---|---|---|
| `houses.created_by_principal_id` | `principals` | SET NULL |
| `house_members.principal_id` | `principals` | CASCADE |
| `house_members.house_id` | `houses` | CASCADE |
| `house_invites.house_id` | `houses` | CASCADE |
| `house_invites.created_by_member_id` | `house_members` | CASCADE |
| `house_recipe_shares.house_id` | `houses` | CASCADE |
| `house_recipe_shares.recipe_id` | `recipes` | CASCADE |
| `house_recipe_shares.shared_by_member_id` | `house_members` | CASCADE (togliere la partecipazione toglie la condivisione) |
| `pantries.house_id`, `shopping_lists.house_id` | `houses` | CASCADE |
| `pantries.created_by_principal_id`, `shopping_lists.created_by_principal_id` | `principals` | SET NULL |
| `shopping_items.checked_by_principal_id`, `shopping_items.created_by_principal_id` | `principals` | SET NULL |
| `room_invites.created_by_member_id` | `room_members` | SET NULL (facoltativa) |
| `rooms.house_id` | `houses` | SET NULL |
| autore di un pasto del calendario (#29) | `principals` | SET NULL |

Vincoli:

- `CHECK (num_nonnulls(owner_principal_id, house_id) = 1)` su `pantries` e `shopping_lists`;
- `CHECK (house_id IS NULL OR room_id IS NULL)` su `shopping_lists`;
- `CHECK (uses >= 0 AND (max_uses IS NULL OR uses <= max_uses))` sugli inviti; `max_uses` tra 1 e 5
  per le case;
- unico su `house_members (house_id, principal_id)` e su `house_invites (token_hash)`.

Indici: `house_members (principal_id, state)` per il filtro; `pantries (house_id)`,
`shopping_lists (house_id, updated_at)`, `house_invites (house_id)`.

Nota: «togliere un membro» non cancella la riga (resta `removed`), quindi le CASCADE da
`house_members` scattano solo quando la persona cancella l'account o la casa viene eliminata.
Revocare gli inviti di chi esce o viene tolto (`UPDATE … SET revoked_at`), cancellare le sue
condivisioni di ricette e togliere la dispensa di casa dalle sue liste personali (§6.2) li fa il
codice di uscita, nella stessa transazione.

### A.4 Ordine dei lock

Ingresso con invito, uscita, togliere qualcuno, cambiare un ruolo:

1. `SELECT … FROM houses WHERE id = :house FOR UPDATE`;
2. per l'ingresso: `SELECT … FROM principals WHERE id = :me FOR UPDATE` (limite di 5 case per
   persona, contro due ingressi contemporanei in case diverse);
3. controlli: stato della partecipazione, posti liberi, case della persona, nome già preso,
   almeno un amministratore dopo la modifica;
4. solo ora l'uso dell'invito (A.2) e la scrittura della partecipazione.

Qualunque errore annulla la transazione: l'invito non perde l'uso. Sempre prima la casa, poi la
persona, per non creare stalli.

**Un ordine solo per tutti** (issue #127). Chi scrive e ha bisogno di più di una di queste righe le
blocca così: casa, calendario, dispensa, stanza, lista, ricetta, righe, persona. Più righe della stessa
tabella si bloccano per `id`. La persona viene ultima perché quasi ogni scrittura la tocca alla fine, con la
chiave esterna di «chi l'ha scritto».

- «Elimina i miei dati» blocca prima le case della persona (anche quelle da cui è uscita), i loro
  calendari, dispense e liste, i suoi, le stanze che ospita e le sue ricette, poi la persona, e solo
  allora cancella (`erasePerson`);
- «Applica» blocca il calendario, la dispensa della proposta (`FOR KEY SHARE`), poi la lista, come
  «Aggiungi gli acquisti»;
- eliminare la casa blocca calendario, dispense e liste prima della cascata (`deleteHouse`);
- eliminare una ricetta blocca le dispense e le liste che la usano (svuotando le loro righe Postgres le
  ricontrolla), la ricetta, e poi scrive su tutti i pasti, le opzioni e le liste che la
  usano. Perciò chi sta per metterla lì la blocca prima di quelle righe, `FOR KEY SHARE`, tutte insieme
  (`holdRecipes`): pasto nuovo, modificato, copiato o ripristinato, opzioni e alternative, scelta e il
  suo annulla, voto che si chiude, «Fai la spesa», «Applica», liste nuove e copiate, «Ho cucinato»,
  ricetta condivisa con la casa.
  Modificare una ricetta, o renderla pubblica, non aspetta loro (`FOR NO KEY UPDATE`). Se nel frattempo è stata eliminata, si risponde come per
  una ricetta che non c'è; una lista la tiene con il solo titolo; un voto che si chiude passa
  all'opzione dopo;
- fa eccezione una lista personale nuova o copiata: la persona, che ne è la proprietaria, viene prima della
  ricetta. Può incrociarsi solo con «Elimina i miei dati» della stessa persona, e si riprova;
- «Elimina i miei dati» non blocca le liste e le dispense di altri che usano le sue ricette pubbliche: anche
  qui si riprova;
- fa eccezione l'ingresso in casa: la persona viene prima del calendario, ma chi entra non è ancora
  della casa e in quel calendario non può avere un'altra scrittura in corso.

Chi aspetta un blocco ha controllato l'accesso prima di aspettare: `requireCalendar`, `requireOwnedPantry`
e `requireList` lo ricontrollano appena lo ottengono, perché intanto la persona può essere stata tolta
dalla casa. In quel caso 404, come sempre.

Se due scritture si incrociano lo stesso, Postgres ne annulla una (`40P01`) e `inTransaction`
(`apps/api/src/transaction.ts`) la rifà da capo, fino a tre volte in tutto, con un'attesa ogni volta
diversa. Perciò dentro una transazione si scrive solo con `tx`: niente chiamate fuori, niente file,
niente contatori che non si annullano.

### A.5 «Ho cucinato» su un pasto di casa

- Evento di dispensa con `operation_id = 'meal:<mealId>'` (unico per dispensa, come oggi).
- Nella stessa transazione: `UPDATE meals SET cooked_at = now(), cooked_by = :me WHERE id = :meal
  AND cooked_at IS NULL`. Se non aggiorna niente, il pasto era già cucinato: niente evento di
  dispensa, solo la voce personale in `cooking_records` con l'`operation_id` del browser.

### A.6 Spunte

- `PUT …/check` aggiorna `checked`, `checked_at`, `checked_by_principal_id` e
  `check_version = check_version + 1`, **non** `version`. Vale anche per
  `apps/api/src/routes/lists.ts:171` e `apps/api/src/routes/rooms.ts:1043`.
- Spunte dalla coda offline: il corpo porta `expectedCheckVersion`. Se `checked` è già il valore
  voluto: 200 senza modifiche. Se `check_version = expectedCheckVersion`: si applica. Altrimenti:
  409 con lo stato attuale; la pagina lo mostra e non ritenta.
- Spunte online: senza `expectedCheckVersion`, vince l'ultima.
- Ogni spunta (non chi la toglie) porta `seen`: serve, manca, parte «q.b.», parole scritte a mano,
  come la pagina li mostrava. Il server blocca la riga, e se `checked` cambierebbe confronta quello
  che resta da comprare (`sameToBuy` in `packages/domain`, con la tolleranza degli arrotondamenti):
  diverso, 409 `VERSION_CONFLICT` con `details.now`, `retryable: false`, niente scritto. Si guarda
  prima di `expectedCheckVersion`. Una nota o un prezzo cambiati non contano. Senza `seen` (una
  pagina aperta prima dell'aggiornamento del sito) la spunta vale per la riga com'è, come prima.
- Chiave della coda in `sessionStorage`: persona e lista. Si svuota all'uscita dall'account e su un
  404 della lista.
