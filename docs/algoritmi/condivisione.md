# Condividere tra persone: case e gruppi

Progetto per l'issue #43, da approvare prima del codice. Serve al calendario condiviso (#29) e al
pianificatore di più giorni (#4). Non cambia niente finché la proprietaria non lo approva; le
scelte approvate vanno poi in `docs/decisions.md` (sono un anticipo di R2, «Collaborazione
persistente tra account», spec §3 e §17.1).

Parole usate qui:

- **persona**: un account PocketID. Gli ospiti (sessioni senza account) sono un caso a parte.
- **casa**: poche persone che condividono dispensa, liste e calendario, a lungo.
- **gruppo** o **stanza**: quello che c'è oggi in «Gruppi», cioè scegliere insieme cosa mangiare
  stasera, con voto o ruota, per 72 ore.

In breve:

1. **Due cose diverse, una sola regola.** La casa dura nel tempo ed è solo per chi ha un account.
   Il gruppo resta com'è: dura 72 ore ed è aperto anche agli ospiti. Inviti, ruoli e controlli
   d'accesso usano lo stesso codice.
2. **Ogni cosa ha un solo padrone**: una persona oppure una casa, mai tutte e due.
3. **Le cose di casa le cambiano tutti i membri.** Gestire la casa (inviti, togliere persone,
   eliminarla) spetta agli amministratori.
4. **Le cose personali restano personali**: allergie, preferite, storico, ricette proprie, negozi e
   prezzi propri. Le allergie pesano nei consigli di casa, ma nessuno le vede.
5. **La migrazione aggiunge e non toglie.** Le tabelle nuove si aggiungono, le colonne nuove partono
   vuote, e tutto quello che esiste oggi resta personale com'è.

## 1. Da dove partiamo

Cosa c'è oggi nel codice (`packages/db/src/schema.ts`, `apps/api/src/routes/{rooms,lists,pantries}.ts`):

| Cosa | Com'è fatto oggi |
|---|---|
| Stanze (`rooms`) | Una persona le crea e ne è host. Durano 72 ore (`ROOM_TTL_HOURS`), poi restano leggibili per 7 giorni e si cancellano. Modi: voto o ruota. Aperte anche agli ospiti. |
| Inviti (`room_invites`) | Token da 192 bit nel frammento del link (`/invito#…`), sul server solo lo SHA-256. Scade con la stanza, si revoca ruotandolo. Nessun limite di usi. Solo l'host invita. |
| Membri (`room_members`) | Una riga per persona e stanza, con ruolo `host` o `member` e stato `active`, `left` o `removed`. I vincoli (dieta, ingredienti esclusi) stanno nella riga e sono privati: all'host arriva solo l'unione, senza nomi. |
| Dispensa condivisa (`room_shared_items`) | Una **copia** delle righe scelte dalla propria dispensa. La dispensa vera non si legge mai. |
| Ricette condivise (`room_recipe_shares`) | Una revisione di una ricetta privata resa leggibile nella stanza. |
| Dispense (`pantries`) | Di una sola persona (`owner_principal_id`), solo con account. Gli eventi di consumo e acquisto (`inventory_events`) sanno già chi li ha fatti (`created_by_principal_id`). |
| Liste (`shopping_lists`) | Di una sola persona. La lista della stanza è dell'host, ha `room_id`, non compare in «Le tue liste»; tutti spuntano, solo l'host cambia la struttura. |
| Controllo d'accesso | `access()` delle stanze restituisce la stanza solo a un membro attivo, altrimenti 404. Liste e dispense filtrano per `owner_principal_id`, altrimenti 404. `requireAccount` dà 401 senza sessione e 403 `ACCOUNT_REQUIRED` all'ospite. |
| Tempo reale | Polling: stanza ogni 3 s, lista ogni 4 s, solo con la scheda visibile, ETag e 304, ritardo crescente dopo gli errori. Nessun websocket. |
| Spunte | `checked` esplicito (`true`/`false`), mai «inverti». Ripetere lo stesso valore non fa niente. Le altre modifiche di una riga chiedono `expectedVersion`, altrimenti 409. |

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
- i membri, ognuno col nome con cui lo vedono gli altri in casa (1–40 caratteri, come nelle stanze);
- le sue dispense (di solito una), le sue liste e il suo calendario (uno per casa).

Ruoli, solo due:

| Ruolo | Cosa può fare in più |
|---|---|
| **Amministratore** | Rinominare la casa, invitare (sempre), revocare inviti, togliere persone, nominare altri amministratori, eliminare la casa. Chi crea la casa è amministratore. |
| **Membro** | Usa tutto quello che è della casa: dispensa, liste, calendario. Invita solo se la casa lo permette (interruttore «Anche gli altri possono invitare», spento di default). |

Gli amministratori possono essere più di uno. Così il caso «se ne va chi l'ha creata» non è un caso
speciale (§6.3).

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
- **Un ponte facoltativo.** Da una casa si può aprire una stanza («Scegliamo insieme»). Il piatto
  scelto va nella lista o nel calendario di casa solo se lo conferma l'host, e solo se l'host è
  membro di quella casa. Chi è nella stanza ma non nella casa non vede niente della casa: vede solo
  la lista della stanza, come oggi.

### 3.3 Più case per persona

**Proposta: sì, fino a 5 case per persona.** L'esempio della issue è reale: la casa di Milano
durante la settimana, quella dei genitori nel fine settimana.

- Nelle pagine Dispensa, Lista e Calendario, in alto, un selettore: «Mie · Casa Milano · Casa di
  mamma». L'ultima scelta si ricorda per persona.
- Come oggi per le dispense (spec §10.1), le scorte di case diverse **non si sommano mai**: avere il
  latte a Milano non vuol dire averlo dai genitori.
- Il calendario personale mostra anche i pasti delle case, ognuno col nome della casa, in sola
  lettura da lì: si cambiano nel calendario di casa.

Con una casa sola per persona il modello sarebbe più semplice solo in apparenza: la tabella dei
membri è la stessa, e cambierebbe soltanto un limite (5 o 1).

### 3.4 Le tabelle

Nuove:

| Tabella | Campi essenziali | Vincoli |
|---|---|---|
| `houses` | id, name, settings (`membersCanInvite`), created_by_principal_id?, version, created_at, updated_at | Nome 1–60 caratteri |
| `house_members` | id, house_id, principal_id, display_name, role (`admin`/`member`), state (`active`/`left`/`removed`), joined_at, left_at?, removed_at?, version | Una riga per persona e casa (chi rientra riattiva la sua riga). Al massimo 6 attivi per casa e 5 case attive per persona, controllati nella transazione d'ingresso. Almeno un amministratore attivo, controllato nelle transazioni che tolgono o fanno uscire qualcuno (§6.3). |
| `house_invites` | id, house_id, token_hash, created_by_member_id, expires_at, max_uses, uses, revoked_at?, created_at | Hash unico; `uses ≤ max_uses`; `max_uses` tra 1 e 5 |
| `house_recipe_shares` | house_id, recipe_id, shared_by_member_id, created_at | Una riga per ricetta e casa |

Cambiate (solo aggiunte, §9):

| Tabella | Cosa cambia |
|---|---|
| `pantries` | Nuova colonna `house_id`. `owner_principal_id` diventa facoltativa. Vincolo: **esattamente uno** dei due è pieno. Nuova colonna `created_by_principal_id`. |
| `shopping_lists` | Come sopra, più: `house_id` e `room_id` non possono essere pieni insieme. |
| `shopping_items` | Nuove colonne `checked_by_principal_id` e `created_by_principal_id`, per scrivere «spuntata da Giulia» e «aggiunta da Bianca». |
| `room_invites` | Nuove colonne `max_uses` (vuota = senza limite, come oggi), `uses` e `created_by_member_id`, per avere lo stesso modello di invito (§5). |
| `rooms` | Nuova colonna `house_id`, facoltativa: la stanza aperta da una casa (§3.2). |

Il calendario di #29 segue la stessa regola del padrone unico: `owner_principal_id` oppure
`house_id`. La forma dei pasti (giorni, colazione, pranzo, merenda, cena, dolce) la decide il
documento di #40.

**Perché «esattamente un padrone»** invece di un padrone più una casa facoltativa: oggi
`owner_principal_id` cancella a cascata. Se la dispensa di casa avesse ancora come padrone chi l'ha
creata, quando quella persona cancella l'account sparirebbe la dispensa di tutti. Con un solo
padrone, una dispensa di casa appartiene alla casa; chi l'ha creata è solo un'informazione
(`created_by`, che diventa vuota quando l'account sparisce).

## 4. Cosa è di chi

| Cosa | Di chi | Come si condivide |
|---|---|---|
| **Ricette proprie** | Personali (private o pubbliche, come oggi) | Caso per caso: «Condividi con Casa Milano» (`house_recipe_shares`). In casa si leggono e si mettono nel calendario e nelle liste, ma le modifica solo chi le ha scritte. Togliere la condivisione non rompe il calendario: resta il titolo, come per le ricette cancellate. |
| **Ricette importate** | Pubbliche per tutti (decisione del 18/12/2026) | Niente da fare: si vedono già. |
| **Preferite** | Personali | Non si condividono. Nei consigli di casa contano nei gusti (§7.2) senza che si sappia di chi sono. |
| **Allergie e cibi che non mangi** (#24) | Personali e private | Mai mostrate agli altri. Escludono le ricette nei consigli di casa e nei pasti di casa a cui quella persona partecipa (§7.1). |
| **Dispensa** | Caso per caso: personale o di casa | Una dispensa nasce personale o di casa. «Porta in casa» trasforma una propria dispensa in dispensa di casa; non si torna indietro da soli, ma chiunque in casa può farne una copia tra le proprie. |
| **Liste della spesa** | Caso per caso: personale o di casa | Si sceglie alla creazione («Per me» o «Per Casa Milano»). «Porta in casa» e «Copia tra le mie», come per la dispensa. La lista di una stanza resta della stanza. |
| **Calendario** | Uno personale per ogni persona, più uno per ogni casa | Il personale è privato. Quello di casa lo vedono e lo cambiano tutti i membri (§6.1). |
| **Storico** («Ho cucinato», giudizio, note) | Personale | Non si condivide. Se si cucina un pasto del calendario di casa, il calendario mostra «cucinato» (è un fatto della casa) e la dispensa di casa scala le quantità. Giudizio e note restano della persona che li ha scritti. |
| **Negozi e prezzi propri** | Personali | Una lista di casa mostra nome del negozio e prezzi che ha usato, ma non apre agli altri il resto dei prezzi di quel negozio. |
| **Gusti nella stanza, voti** | Della stanza, come oggi | Nessun cambiamento. |

## 5. Inviti

### 5.1 Il link

Lo stesso schema delle stanze, che funziona:

- token da 192 bit nel frammento (`/casa/invito#<token>`); sul server solo lo SHA-256; la pagina lo
  toglie subito dalla barra degli indirizzi; anteprima e ingresso con `POST`;
- **scadenza**: 1 giorno, 7 giorni (default) o 30 giorni;
- **numero di usi**: 1 (default) fino a 5. Ogni ingresso riuscito conta un uso. «Uno solo» è il caso
  normale (un link per persona); «fino a 5» serve per una casa nuova da riempire in una volta;
- **revoca**: in «Gestisci la casa» c'è l'elenco dei link ancora validi: chi l'ha creato, quando,
  usi rimasti, scadenza. «Revoca» lo spegne subito. Il link in chiaro non si rivede (il server
  non lo conosce): se serve se ne crea uno nuovo;
- un link creato da una persona che poi esce o viene tolta si revoca da solo.

L'ingresso conta l'uso in modo atomico, nella stessa transazione che controlla il numero di posti:

~~~text
UPDATE house_invites SET uses = uses + 1
WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > now() AND uses < max_uses
RETURNING house_id
~~~

Se due persone usano insieme l'ultimo uso, una entra e l'altra legge «Questo invito non vale
più».

### 5.2 Chi può invitare

Gli amministratori sempre; gli altri membri solo con l'interruttore «Anche gli altri possono
invitare» acceso. Un link fa entrare sempre come **membro**: amministratori si diventa solo per
nomina.

### 5.3 Chi entra e cosa vede

- **Serve un account.** Gli account li crea solo la proprietaria (PocketID). Un ospite che apre il
  link vede il nome della casa e «Per entrare serve un account: chiedilo a chi ti ha invitato»,
  con «Accedi». Dopo l'accesso torna all'invito.
- **Prima di entrare** l'anteprima mostra: nome della casa, chi invita, quante persone ci sono, e
  cosa vuol dire entrare: «Condividerai dispensa, liste e calendario di casa. Le tue allergie
  restano private: contano nei consigli senza che gli altri le vedano. Quello che scrivi in casa
  resta alla casa anche se esci». Poi si sceglie il nome con cui farsi vedere.
- **Dopo**, chi entra vede tutto quello che è **della casa**, anche il passato: calendario dei
  giorni scorsi, liste archiviate, dispensa. È la memoria della casa. Non vede niente di personale
  degli altri: storico, preferite, allergie, liste e dispense personali.
- Chi era stato **tolto** non rientra con un link creato prima di essere tolto; con un link nuovo
  sì. Così togliere qualcuno è una decisione che tiene, e riammetterlo è una decisione esplicita.

### 5.4 Le stanze con lo stesso modello

Gli inviti delle stanze prendono gli stessi campi (`max_uses`, `uses`, `created_by_member_id`) con
valori che non cambiano niente: senza limite di usi, solo l'host, scadenza con la stanza. Il codice
di token, anteprima, uso e revoca diventa uno solo (`apps/api/src/sharing/`), usato da tutte e due.

## 6. Usare, uscire, togliere

### 6.1 Chi cambia cosa dentro la casa

Proposta: **dentro la casa tutti i membri cambiano tutto** quello che è della casa: righe della
dispensa, liste, pasti del calendario. È una casa, non una stanza con un host. Per non perdere il
filo:

- ogni pasto del calendario e ogni riga aggiunta a mano dice chi l'ha messa;
- ogni spunta dice chi l'ha fatta;
- gli eventi della dispensa (acquisti, consumi) hanno già chi li ha fatti;
- **eliminare una lista la archivia** (`list_status = archived` c'è già). Solo un amministratore o
  chi l'ha creata la elimina per sempre;
- eliminare un pasto del calendario si annulla per qualche secondo («Annulla»), come le altre azioni
  rapide.

L'alternativa «solo chi l'ha creato modifica» è più rigida e in una casa di due persone diventa
fastidiosa (lui non può spostare la cena che ho messo io). È la domanda 2 della issue, in fondo.

### 6.2 Uscire

Chi esce:

- **perde l'accesso subito**: tutto della casa gli risponde 404, anche i link che aveva salvato;
- **tiene tutto il personale**: storico, preferite, ricette, liste e dispense proprie;
- prima di uscire gli si propone «Copia tra le mie» per le liste aperte e la dispensa di casa
  (**copie**: la casa non perde niente);
- quello che ha scritto in casa resta alla casa: i pasti che ha messo, le righe che ha aggiunto.
  Sotto il suo nome compare «non è più in casa»;
- le sue ricette condivise con la casa smettono di essere condivise; nel calendario resta il titolo;
- i suoi link d'invito ancora validi si revocano.

### 6.3 Togliere qualcuno, e quando se ne va l'amministratore

- **Togliere** spetta agli amministratori. Per chi viene tolto è come uscire, ma senza la proposta
  di copia: perde l'accesso subito.
- **Esce un amministratore e ce ne sono altri**: niente di speciale.
- **Esce l'ultimo amministratore**: prima di uscire deve sceglierne un altro tra i membri
  («Chi gestisce la casa dopo di te?»). Se la casa ha altre persone non può uscire senza scegliere.
- **L'ultimo amministratore sparisce senza scegliere** (account cancellato, o pulizia degli account
  inattivi dopo 730 giorni): diventa amministratore il membro in casa da più tempo. Lo fa la stessa
  transazione che cancella l'account, così la casa non resta mai senza nessuno che la gestisca.
- **Esce l'ultima persona**: «Sei l'ultima persona: uscendo elimini la casa con dispensa, liste e
  calendario». Prima propone le copie. Se l'ultima persona sparisce senza passare da qui (account
  cancellato), la casa vuota si elimina con la pulizia notturna.
- **Eliminare la casa** (solo un amministratore) cancella dispense, liste, calendario, inviti e
  membri della casa. Lo storico personale di ognuno resta.

Oggi in una stanza l'host che esce chiude la stanza (spec §14.2). Per le case non va bene: una casa
non deve chiudersi perché la persona che l'ha creata trasloca.

### 6.4 Cancellare i propri dati ed esportarli

- `DELETE /me/data` cancella il personale e le proprie partecipazioni alle case. Le cose della casa
  restano alla casa; chi le aveva scritte diventa «una persona che non è più in casa». Con le regole
  del §6.3 la casa non resta mai senza amministratore.
- `/me/export` aggiunge le case di cui si è membri, con quello che è della casa, segnato «della casa
  Casa Milano». Non include i nomi degli altri oltre a quelli già visibili in casa, né niente di
  loro personale.
- La fusione ospite → account (`mergePrincipalInto`) non cambia: un ospite non può essere in una
  casa, quindi non c'è niente di casa da fondere.

## 7. Privacy

### 7.1 Le allergie degli altri

Nei consigli di casa e nei pasti del calendario di casa contano i **vincoli rigidi di chi mangia**,
uniti, come oggi nelle stanze (`unionConstraints`). Nei consigli di casa fuori dal calendario
contano tutti i membri attivi:

- un pasto del calendario ha «A tavola»: di default tutti i membri, si può togliere qualcuno
  («stasera Giulia non c'è»). Contano solo i vincoli di chi è a tavola. Si possono aggiungere
  ospiti che non sono in casa, con i loro vincoli scritti a mano, come i «commensali non votanti»
  delle stanze;
- il server calcola l'unione e la usa come filtro rigido: **una ricetta che viola il vincolo di
  qualcuno a tavola non viene mai proposta**;
- **cosa si vede**: solo «Esclusa per le esigenze di chi è a tavola», mai quale ingrediente né di
  chi. L'elenco dei vincoli degli altri non arriva mai al browser;
- se qualcuno mette a mano nel calendario una ricetta che viola un vincolo di chi è a tavola,
  compare un avviso senza dettagli: «Qualcuno a tavola non può mangiarla». Non si blocca: si può
  togliere quella persona da «A tavola» o cambiare ricetta. Chi ha il vincolo vede invece il
  dettaglio suo, come in #24 («Contiene: arachidi»);
- ognuno, se vuole, può accendere nelle Impostazioni «In casa, gli altri possono vedere le mie
  esigenze». È spento di default.

**Un limite da dire onestamente.** In una casa di due persone, se una ricetta con le arachidi
viene esclusa e io non sono allergica, capisco che lo è l'altra. Non lo si può evitare se il filtro
deve funzionare. Lo riduciamo: niente nomi, niente ingredienti, niente elenchi. L'anteprima
dell'invito lo dice prima di entrare.

### 7.2 Gusti e storico

- Lo storico resta personale. I consigli di casa usano il profilo dei gusti di ognuno solo dentro
  la formula di gruppo del motore unico (#39, `docs/algoritmi/consigli.md`).
- La frase che spiega una proposta non nomina mai il giudizio di una persona: «piace a tutti e
  due» va bene, «Giulia l'ha segnata "non rifarei"» no.
- «Cucinato» nel calendario di casa è visibile (è un fatto della casa); giudizio e note no.

### 7.3 Dispensa e prezzi

- Una lista di casa usa solo dispense di casa (o nessuna). Una lista personale può usare la propria
  dispensa o quella di una propria casa. Così una lista di casa non mostra mai a Giulia che cosa c'è
  nella dispensa personale di Bianca.
- Condividere in una stanza dalla dispensa di casa resta una copia delle righe scelte, come oggi
  (`room_shared_items`). Lo può fare qualunque membro della casa.

## 8. Autorizzazione

Le regole di `AGENTS.md` restano tutte, e si estendono così:

1. **Tutte le rotte di casa chiedono un account** (`requireAccount`): 401 senza sessione, 403
   `ACCOUNT_REQUIRED` da ospite. Il controllo avviene prima di guardare l'id, quindi non rivela
   niente.
2. **Il principal viene sempre dalla sessione.** Un `houseId` nel corpo o nel percorso si accetta
   solo se chi chiama ne è membro attivo; altrimenti 404.
3. **Un aiuto solo per l'accesso**, come `access()` delle stanze: `houseAccess(db, houseId,
   principalId)` restituisce casa e membership attiva, oppure 404. Estraneo, ex membro, persona
   tolta e id malformato rispondono tutti 404, con la stessa risposta.
4. **Un predicato solo per «posso vedere questa riga»**, usato in ogni query di dispense, liste e
   calendario al posto di `owner_principal_id = ?`:

   ~~~text
   owner_principal_id = :me
   OR house_id IN (SELECT house_id FROM house_members
                   WHERE principal_id = :me AND state = 'active')
   ~~~

   Una riga che non passa risponde 404, senza dire se esiste.
5. **I ruoli si leggono dalla membership, mai dal browser.** Un membro che prova un'azione da
   amministratore riceve 403 (vede già la casa, quindi non c'è niente da nascondere). Un estraneo
   riceve 404 anche sulle azioni da amministratore.
6. **I riferimenti incrociati si controllano.** Il `pantryId` di una lista di casa deve essere di
   quella casa; una ricetta privata nel calendario di casa deve essere condivisa con la casa; un
   `itemId` deve appartenere alla lista del percorso. Se il controllo fallisce: 404.
7. **Le versioni non autorizzano niente** (spec §21.6). Un aggiornamento con `WHERE version = ?`
   comprende anche il predicato di accesso. Zero righe aggiornate si distinguono tra conflitto
   (409) e assenza (404) senza rivelare dati.
8. **I link non danno poteri.** Un token di invito fa entrare come membro e basta.

## 9. Migrazione senza perdere niente

Segue la spec §19.8: aggiunta compatibile, poi riempimento idempotente, poi codice nuovo, ed
eventuali rimozioni solo in un rilascio successivo. Qui non ne serve nessuna.

### 9.1 Una migrazione, solo aggiunte

`pnpm db:generate --name houses`, poi:

1. crea `houses`, `house_members`, `house_invites`, `house_recipe_shares` con i loro tipi
   (`house_member_role`, `house_member_state`). Sono tipi **nuovi**, quindi niente
   `ALTER TYPE … ADD VALUE`, il problema che ha costretto a riscrivere la `0008` (il migratore
   applica tutto in una transazione);
2. `pantries` e `shopping_lists`: aggiunge `house_id` (vuota) e `created_by_principal_id` (vuota),
   la riempie con `owner_principal_id` (`UPDATE … WHERE created_by_principal_id IS NULL`, quindi
   ripetibile), toglie il `NOT NULL` da `owner_principal_id` e aggiunge il vincolo «esattamente un
   padrone». Tutte le righe di oggi lo rispettano: hanno un padrone e nessuna casa;
3. `shopping_lists`: vincolo «non casa e stanza insieme» (oggi nessuna lista ha una casa);
4. `shopping_items`: aggiunge `checked_by_principal_id` e `created_by_principal_id`, vuote. Le
   spunte vecchie restano spunte, senza nome;
5. `room_invites`: aggiunge `max_uses` (vuota = senza limite), `uses` (0) e
   `created_by_member_id` (riempita con il membro host della stanza). I link già distribuiti
   continuano a funzionare come prima. Gli usi si contano da qui in avanti: quelli passati non si
   possono ricostruire, e non serve, perché senza limite non contano;
6. `rooms`: aggiunge `house_id`, vuota;
7. indici: `house_members (principal_id, state)` per il predicato del §8, `house_id` su
   `pantries` e `shopping_lists`, `house_invites (house_id)`.

### 9.2 Cosa succede alle tabelle di oggi

| Tabella | Dopo la migrazione |
|---|---|
| `rooms` | Uguali, con `house_id` vuota. Nessuna stanza diventa una casa: le stanze durano 72 ore, accettano ospiti e servono a scegliere una cena, non a vivere insieme. Da una stanza aperta chi ha un account potrà fare «Fate una casa con queste persone?», che crea la casa e mostra un link: è un'azione, non una migrazione. |
| `room_invites` | Uguali più tre campi che non cambiano il comportamento. |
| `room_members` | Uguali. |
| `room_shared_items` | Uguali. La sola differenza nel codice: si può condividere anche da una dispensa di casa, se se ne è membri. |
| `room_recipe_shares` | Uguali. |
| `pantries` | Tutte personali come prima. Diventano di casa solo con «Porta in casa», fatto dal padrone. |
| `shopping_lists` | Tutte personali o di stanza come prima. |

### 9.3 Il codice dopo la migrazione

- Le query passano da `owner_principal_id = :me` al predicato del §8. Per le righe senza casa il
  risultato è identico a oggi: lo dimostrano i test di accesso esistenti
  (`apps/api/test/access.test.ts`), che devono restare verdi senza modifiche.
- `owner_principal_id` facoltativa cambia i tipi in alcuni punti (per esempio `loadListWhere`, che
  usa il padrone della lista per i nomi dei negozi). Per una lista di casa la regola diventa: i
  negozi visibili a chi ha calcolato la lista, salvati nel calcolo (§4, negozi e prezzi propri).
- La fusione ospite → account riscrive in modo generico tutte le chiavi verso `principals`: le
  colonne nuove `created_by_*` ci rientrano da sole.

### 9.4 Come si prova

- Un test di migrazione come `apps/api/test/migration-public.test.ts`: database fermo alla
  migrazione precedente, con dati sintetici (dispense, liste, stanze aperte con inviti); si applica
  la nuova e si controlla che i conteggi siano identici, che ogni riga abbia lo stesso padrone, che
  i link d'invito vecchi entrino ancora, e che una seconda esecuzione del riempimento non cambi
  niente.
- Backup prima del rilascio: il `pg_dump` notturno c'è già (`docs/deploy.md`). Per questa
  migrazione conviene farne uno a mano subito prima.

## 10. Insieme nello stesso momento

### 10.1 Due persone al supermercato

Bianca e Giulia spuntano la stessa lista di casa, in corsie diverse.

- **Spunte**: valore esplicito (`checked: true/false`), come oggi. Se tutte e due spuntano il latte,
  la seconda spunta non fa niente e va bene. Se una spunta e l'altra toglie la spunta, vince
  l'ultima: tutte e due erano intenzioni valide, e la riga mostra «spuntata da Giulia alle 18:42»,
  così si capisce cosa è successo. Le spunte non chiedono la versione: chiederla farebbe solo
  comparire errori a chi ha in mano il carrello.
- **Il resto di una riga** (nome, quantità, nota, prezzo pagato) chiede `expectedVersion`. Se
  intanto è cambiata: 409, la riga si ricarica e la modifica si rifà («Giulia ha appena cambiato
  questa riga»).
- **Cambiamenti alla struttura** (ricalcolo dalle ricette, porzioni) usano la versione della lista,
  come oggi (spec §15.3). Una spunta non cambia la versione della lista, così non blocca un
  ricalcolo in corso e viceversa (spec §21.4).
- **Due righe diverse non si bloccano mai** a vicenda.

### 10.2 Aggiornamenti: polling adesso, SSE dopo se serve

**Proposta: polling**, come oggi per le stanze.

- La lista aperta chiede `GET` ogni 4 s con `If-None-Match`. Se non è cambiato niente la risposta è
  un 304 di poche centinaia di byte. Calendario e dispensa di casa ogni 15 s (cambiano meno).
- Solo con la scheda visibile; al ritorno un aggiornamento subito; dopo gli errori il ritardo cresce
  fino a 30 s. È tutto già fatto con TanStack Query.

Perché non subito SSE:

- con 2–6 persone il polling costa pochissimo, e quattro secondi in corsia bastano;
- SSE vuol dire connessioni lunghe dietro nginx, che è della macchina e non di questo repo
  (servirebbe una modifica alla macchina), più un modo per avvisare tutti i processi dell'API
  (`LISTEN/NOTIFY` di Postgres);
- sul telefono le connessioni lunghe cadono spesso: servirebbe comunque il polling come riserva.

Come restare pronti: se un giorno passiamo a SSE, l'evento dirà solo «la lista X è alla versione
N», e il browser rifarà la stessa `GET` di oggi. Cambierebbe solo chi dà il via al ricaricamento.

### 10.3 Senza rete

In un supermercato interrato la rete va e viene. Proposta, entro i limiti della spec (§15.5,
niente service worker né app installabile, §3.2):

- le spunte fatte senza rete restano **in una coda** nella pagina (e in `sessionStorage`, così
  sopravvivono a un ricaricamento della scheda per sbaglio). La riga mostra «non ancora salvata»;
- al ritorno della rete la coda si invia in ordine. Ogni spunta ha la sua `Idempotency-Key`, quindi
  rimandarla non fa danni;
- **una spunta fatta senza rete porta la versione della riga che si vedeva**. Se nel frattempo
  qualcuno ha cambiato quella riga, il server non sovrascrive: tiene il suo stato e la pagina lo
  dice («Mentre eri senza rete Giulia ha tolto la spunta al latte»). Online vince l'ultima spunta;
  da offline vince chi era online;
- chiusa la scheda, la coda non salvata si perde. La pagina lo avvisa prima di chiudere se ci sono
  spunte in coda. Non promettiamo la lista offline dopo la chiusura (spec §15.5).

### 10.4 Calendario e dispensa

- Ogni pasto del calendario ha la sua versione: due persone che cambiano pasti diversi non si
  disturbano; sullo stesso pasto la seconda riceve 409 e vede cosa ha messo l'altra.
- La dispensa ha già versioni per lotto ed eventi idempotenti (`operation_id`): «Ho cucinato» due
  volte non scala due volte, anche da due telefoni.

## 11. Scenari

**Due coinquiline.** Bianca crea «Casa Milano» e porta in casa la sua dispensa «Casa». Crea un link
da un uso, valido 7 giorni, e lo manda a Giulia, che ha un account. Giulia lo apre, legge cosa si
condivide, sceglie «Giulia» ed entra. Vede la dispensa e il calendario. Domenica mettono i pasti
della settimana e ne esce una lista di casa. Al supermercato spuntano insieme (§10.1). Le allergie
di Giulia tolgono dai consigli le ricette con le arachidi, ma Bianca vede solo «Esclusa per le
esigenze di chi è a tavola».

**Una coppia che non vive insieme.** Creano «Noi due» solo per calendario e lista del weekend. Le
dispense restano personali: nessuno deve portarne una in casa.

**Amici che scelgono la cena.** Bianca apre una stanza come oggi, gli amici entrano anche da ospiti
e votano. Se la stanza è stata aperta da «Casa Milano», alla fine Bianca può mettere il piatto
scelto nel calendario di casa o nella lista di casa. Gli amici non vedono niente della casa.

**Qualcuno se ne va.** Giulia trasloca. Prima di uscire copia la lista aperta tra le sue. Esce e
non vede più niente di Casa Milano. I pasti che aveva messo restano, con «Giulia (non è più in
casa)». Bianca resta, ed è ancora amministratrice.

**Se ne va chi ha creato la casa.** Bianca trasloca e Giulia resta. Uscendo, Bianca deve scegliere
chi gestisce la casa: sceglie Giulia, che diventa amministratrice. La casa continua senza perdere
niente.

**Due case.** Bianca è in «Casa Milano» e in «Casa di mamma». In Dispensa sceglie in alto quale
guardare. Il latte di Milano non conta per la cena dai genitori.

## 12. Test di autorizzazione

Chi prova:

- **amministratore**: membro attivo con ruolo `admin`;
- **membro**: membro attivo con ruolo `member`;
- **ex membro**: uscito (`left`);
- **tolto**: tolto da un amministratore (`removed`);
- **estraneo**: un account che non è nella casa;
- **ospite**: una sessione senza account;
- **senza sessione**.

Risposte attese, per ogni famiglia di rotte:

| Rotta | Amministratore | Membro | Ex membro, tolto, estraneo | Ospite | Senza sessione |
|---|---|---|---|---|---|
| Leggere la casa, i membri, gli inviti attivi | 200 | 200 (inviti: solo se può invitare, altrimenti 403) | 404 | 403 | 401 |
| Rinominare, impostazioni, eliminare la casa | 200/204 | 403 | 404 | 403 | 401 |
| Creare un invito | 201 | 201 se `membersCanInvite`, altrimenti 403 | 404 | 403 | 401 |
| Revocare un invito | 204 | 204 per i link che ha creato, altrimenti 403 | 404 | 403 | 401 |
| Anteprima invito valido | 200 | 200 | 200 (l'estraneo è chi deve entrare); tolto: 404 con link vecchio | 200 con «serve un account» | 200 con «serve un account» |
| Entrare con un invito valido | già dentro: 200 senza usare il link | già dentro: 200 senza usare il link | 200; tolto con link vecchio: 404 | 403 | 401 |
| Togliere un membro, nominare amministratori | 200 | 403 | 404 | 403 | 401 |
| Uscire | 200 (ultimo amministratore senza successore: 409) | 200 | 404 | 403 | 401 |
| Dispensa di casa: leggere, cambiare lotti, «Ho cucinato» | 200 | 200 | 404 | 403 | 401 |
| Liste di casa: leggere, spuntare, righe, ricalcolo | 200 | 200 | 404 | 403 | 401 |
| Liste di casa: archiviare | 200 | 200 | 404 | 403 | 401 |
| Liste di casa: eliminare per sempre | 204 | 204 se l'ha creata, altrimenti 403 | 404 | 403 | 401 |
| Calendario di casa: leggere e cambiare | 200 | 200 | 404 | 403 | 401 |
| Ricetta privata condivisa con la casa: leggere | 200 | 200 | 404 | 403 | 401 |
| Liste e dispense personali di un altro membro | 404 | 404 | 404 | 403 | 401 |

Altri casi, da provare uno per uno:

- **Id malformato** su ogni rotta: 404, mai 400 o 500.
- **Id di un'altra casa** nel percorso o nel corpo (un `pantryId` di Casa B in una lista di Casa
  A, un `itemId` di un'altra lista): 404.
- **Ex membro con un link salvato** a una lista o a un pasto: 404 dal momento in cui esce, anche a
  pagina aperta (il polling successivo risponde 404 e la pagina lo dice).
- **Corse**: due ingressi sull'ultimo uso di un link (uno solo entra); un ingresso sul settimo
  posto (409, «la casa è piena»); due amministratori che si tolgono a vicenda insieme (resta sempre
  almeno un amministratore); due spunte opposte sulla stessa riga (vince l'ultima, nessun errore).
- **Privacy**: le risposte di casa, di calendario e dei consigli non contengono mai i vincoli
  degli altri membri. Il test cerca nel JSON gli id degli ingredienti esclusi da un altro membro.
- **Ospite → account**: un ospite che accede dopo aver aperto un invito entra nella casa con il
  suo account, e nessuna riga di casa resta all'ospite.
- **Una tabella che si controlla da sola**: un test elenca tutte le rotte registrate sotto
  `/houses` e fallisce se una non compare nella matrice. Così una rotta nuova non può nascere
  senza i suoi test di accesso.

Tutti con dati sintetici, nei test API con Postgres vero (`pnpm test`).

## 13. Ordine di lavoro proposto

1. Migrazione e test di migrazione (§9), senza interfaccia.
2. Case, membri, inviti: API, matrice di accesso (§12), pagina «Casa» con invito e uscita.
3. Dispense e liste di casa: il predicato del §8, «Porta in casa», «Copia tra le mie», spunte con
   nome, coda offline.
4. Il calendario di #29 sopra a tutto questo, con la spesa della settimana di #40.

Ogni passo è una PR, con la voce in `docs/decisions.md` e la tabella delle tappe del `README.md`
aggiornata.

## 14. Domande per Bianca

1. **Più case per persona?** Proposta: sì, fino a 5, con un selettore in alto in Dispensa, Lista e
   Calendario (§3.3). Le scorte di case diverse non si sommano mai.
2. **Il calendario di casa: tutti modificano, o solo chi ha messo il pasto?** Proposta: tutti, con
   scritto chi ha messo cosa e «Annulla» dopo un'eliminazione (§6.1).
3. **Chi può invitare?** Proposta: gli amministratori, più un interruttore della casa «Anche gli
   altri possono invitare», spento di default (§5.2).
4. **Chi entra vede il passato della casa** (calendario dei giorni scorsi, liste archiviate)?
   Proposta: sì, perché è della casa. Mai il personale degli altri (§5.3).
5. **Allergie in casa**: basta «Esclusa per le esigenze di chi è a tavola», senza dettagli, con
   un interruttore personale per mostrarle agli altri (§7.1)? Oppure le vuoi sempre visibili dentro
   la casa?
6. **Una dispensa o una lista personale si può portare in casa?** Proposta: sì, con «Porta in
   casa», e indietro solo copiandola (§4).
7. **Quante persone al massimo in una casa?** La issue dice 2–6. Proposta: 6, configurabile come
   i 12 delle stanze.
8. **L'ultima persona che esce** elimina subito la casa (dopo aver proposto le copie), o la casa
   resta 30 giorni per un ripensamento? Proposta: subito, con conferma (§6.3).
9. **Aggiornamenti**: va bene il polling ogni 4 s sulla lista aperta, e SSE solo se un giorno
   servisse (§10.2)?
10. **Ponte gruppo → casa** (§3.2): vuoi già nella prima versione «Scegliamo insieme» dalla casa,
    con il piatto scelto che va nel calendario di casa, o lo rimandiamo dopo il calendario?
