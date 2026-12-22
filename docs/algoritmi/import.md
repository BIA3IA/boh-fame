# Importare le ricette

Progetto, non codice. Risponde alla issue #44 e serve a #31 (la pagina «Importa») e #32 (il
modulo della ricetta). Le domande aperte sono state decise il 18/12/2026 su delega della
proprietaria: sono in fondo, al §12, e si possono cambiare. `docs/decisions.md` («Importare le
ricette») rimanda qui.

Riferimenti: spec §8 (importazione e fonti), §9 (ingredienti), §17.7 (AI), §22 (job);
`docs/sources.md` (GialloZafferano, TikTok); `docs/algoritmi/alimenti.md` (PR #47) per le righe
degli ingredienti e gli alimenti.

In breve:

1. **Siti**: prima i dati strutturati della pagina (JSON-LD, poi microdata). Poi, solo dove la
   fonte lo permette, un'AI che legge il testo della pagina. Alla fine solo titolo e immagine,
   salvati come segnalibro privato. Un sito che non è nel registro non si apre mai.
2. **Tanti link insieme**: l'API ne accetta già 20; la pagina li mette in un riquadro secondario,
   sotto il campo per un link solo, con un resoconto di una riga per ogni link.
3. **Le righe degli ingredienti** le legge solo il lettore a regole di `alimenti.md`. L'AI, quando
   è accesa, può solo mettere in fila il testo; ogni numero che scrive deve stare nel testo di
   partenza.
4. **Dopo l'import** ogni riga passa dall'abbinamento agli alimenti, e la ricetta si salva solo
   con una categoria.
5. **TikTok con la voce**: dopo il link, carichi tu il video salvato dal telefono. Il server
   estrae l'audio, lo trascrive con whisper.cpp sulla macchina, unisce trascrizione e didascalia,
   poi cancella video e audio. Nella ricetta resta solo il testo che serve.
6. **La prova di whisper.cpp** (§8): il modello `small` legge bene una ricetta parlata di un
   minuto in circa mezzo minuto con 2 thread su questa macchina, con 0,84 GB di memoria.

## 1. Parole

| Parola | Cosa vuol dire qui | Dove sta oggi |
|---|---|---|
| **Fonte** | Un sito o un servizio nel registro, con i suoi permessi | `recipe_sources`, `docs/sources.md` |
| **Lotto** | Un gruppo di link importati insieme | `import_batches` |
| **Elemento** | Un link del lotto, con il suo esito | `import_items` |
| **Bozza** | La ricetta letta, da controllare prima di salvarla | `recipe_drafts` |
| **Lettore** | Una funzione pura che trasforma un testo in campi: didascalia, righe, trascrizione | `packages/domain` |
| **Trascrizione** | Il testo delle parole dette nel video | nuova |
| **Segnalibro** | Un link con titolo e immagine, senza ingredienti né passaggi | nuovo |

## 2. Cosa c'è già

Il documento parte da `main` (1bcc728).

- **La pipeline** è un job per elemento (`apps/api/src/import/pipeline.ts`): controllo della
  fonte e dei permessi, limite di richieste al minuto, recupero con il client sicuro, estrazione,
  bozza, doppioni. Un elemento finito non si rifà.
- **JSON-LD** (`jsonld.ts`): oggetto singolo, array, `@graph`, più tipi; passi e sezioni in
  ordine; entità HTML decodificate. Se non trova una ricetta l'elemento fallisce con «In questa
  pagina non abbiamo trovato una ricetta leggibile». Più ricette nella pagina: errore
  `MULTIPLE_RECIPES`.
- **TikTok** (`tiktok.ts`): solo l'oEmbed pubblico. La didascalia la legge `caption.ts`, a regole.
  Dal 22/12/2026 serve la **chiave AI personale** di chi importa, e quando le regole non bastano la
  didascalia la mette in ordine l'AI (`chiavi-ai.md`). `sendToAIAllowed` è `true` per TikTok e, dallo
  stesso giorno, per «Altri siti» (§3.2).
- **I tag dedotti** (`tags.ts`): categoria da `recipeCategory`, poi dalle parole chiave, poi dal
  titolo; per TikTok gli hashtag fanno da parole chiave. Difficoltà stimata da tempo e passaggi
  (`docs/decisions.md`, «Pagina ricetta, tag e modalità cucina»).
- **Il lotto**: l'API accetta fino a 20 link (`ImportLimits.urlsPerBatch`), con un esito per link:
  `queued`, `running`, `ready`, `imported`, `duplicate`, `failed`, `cancelled`. Una riga che non è
  un link diventa un elemento fallito; un link ripetuto nello stesso lotto conta una volta sola.
  Al massimo 5 lotti attivi per persona.
- **La PR #55** (aperta) porta la pagina «Importa» a un link alla volta, come ha chiesto la
  proprietaria, e toglie le selezioni consigliate dalla pagina (l'API resta).
- **Le bozze** si cancellano 7 giorni dopo il salvataggio o lo scarto, 30 giorni se nessuno le ha
  guardate (`docs/decisions.md`, «Conservazione»).
- **Le ricette importate e salvate sono pubbliche**, una per indirizzo canonico (AGENTS.md).

Da Mealie (AGPL) prendiamo solo idee, mai codice: l'ordine dei tentativi, il resoconto per riga,
la trascrizione dei video.

## 3. Siti: l'ordine dei tentativi

Vale per una fonte del registro con `fetchAllowed`, e per tutti gli altri siti con la voce
«Altri siti» (§3.4).

### 3.1 I tentativi

La pagina si scarica **una volta**. Poi si prova, in quest'ordine, e ci si ferma al primo che
trova una ricetta:

1. **JSON-LD `Recipe`**, come oggi.
2. **Microdata `Recipe`** (`itemtype="https://schema.org/Recipe"`, `itemprop`). Stessi campi,
   stessa forma `ExtractedRecipe`, stessa bozza. Lo chiede la spec §8.4 («altri dati
   strutturati»), ed è ancora un lettore senza AI. Si prova con pagine sintetiche.
3. **Selettori scritti per un sito**: solo per una fonte registrata, solo se le prime due strade
   non bastano, con test su pagine sintetiche. Oggi nessuno.
4. **Un'AI che legge il testo della pagina**: solo se la fonte ha `sendToAIAllowed` e la chiave
   c'è (3.2). Dal 22/12/2026 vale per «Altri siti».
5. **Solo titolo e immagine**: dai metadati della pagina (`og:title` o `<title>`, `og:image`,
   l'indirizzo canonico). La bozza propone un **segnalibro** (3.3).

Se a un passo la ricetta c'è ma è incompleta (manca il procedimento, mancano i tempi), ci si
ferma lì: la bozza dice cosa manca, come oggi. L'AI **non riempie i buchi** di una ricetta
strutturata. Mescolare i due farebbe sembrare della fonte un pezzo che la fonte non ha scritto.

Le pagine con più ricette restano come oggi (`MULTIPLE_RECIPES`).

### 3.2 L'AI che legge la pagina

Dal 22/12/2026 vale per le pagine di «Altri siti» (3.4) che non hanno una ricetta strutturata, e solo
se chi importa ha salvato la **sua** chiave AI (`chiavi-ai.md`). Senza una chiave che funziona non cambia
niente: titolo e immagine (3.3). Il codice sta in `page-text.ts` (il testo), `page-ai.ts` (la bozza) e
`pipeline.ts` (quando si chiede). Le regole sono quelle della didascalia, più queste:

- **Cosa parte**: solo il testo visibile della parte principale della pagina, senza HTML, script,
  immagini o commenti, al massimo 12.000 caratteri, dentro un tag e con l'istruzione di trattarlo
  come dato. Restano fuori anche menu, piè di pagina, commenti dei lettori e quello che la pagina
  nasconde con i suoi attributi (`hidden`, `aria-hidden`, `style`): un testo nascosto solo da un foglio
  di stile non si riconosce. La parte principale è il `main` più lungo, poi l'`article` più lungo, poi
  tutta la pagina. Si estrae nel thread della pagina (3.4). Sotto gli 80 caratteri non si chiede.
- **Ogni numero va controllato** (§5.3): un numero scritto dall'AI che non compare nel testo
  della pagina si toglie. Nei passaggi il testo resta e la revisione lo segnala, come per TikTok.
- **Ogni campo è dedotto**: stato `inferred`, metodo `ai-page`. Nella revisione una fascia dice
  «Letta dall'AI: controlla dosi e tempi con la pagina originale».
- **Se il sito non vuole, no**: il testo non parte se il `robots.txt` esclude quella pagina per almeno
  un agente AI che nomina (`ClaudeBot`, `Claude-User`, `anthropic-ai`, `GPTBot`, `ChatGPT-User`,
  `OAI-SearchBot`, `Google-Extended`, `CCBot`, `PerplexityBot` e simili, elenco in `robots.ts`). Vale per ogni indirizzo di un
  redirect e per quello canonico. Se il `robots.txt` non si è potuto leggere (errore, 401, 403, 429) la pagina si apre lo stesso
  (3.4), ma all'AI non va: non sappiamo cosa chiede il sito. Un file che non c'è (404, 410) non esclude niente.
- **Si paga una volta**: come per TikTok (`chiavi-ai.md` §5). E non si chiede se la ricetta è già
  pubblica da un'importazione di altri. Incollare di nuovo una pagina **propria**, già salvata o ancora in
  bozza, è chiedere una lettura nuova: si paga di nuovo, come per TikTok.
- **Se non è una ricetta**, o se l'AI non risponde, resta solo titolo e immagine. Nel secondo caso il
  messaggio dice prima perché.

**GialloZafferano non ci passa mai**: le sue condizioni hanno una clausola sull'estrazione per i
sistemi AI (spec §8.2), e `sendToAIAllowed` resta `false`. Il codice lo ripete per `giallozafferano.it`,
`giallozafferano.com` e tutti i loro sottodomini (`mayGoToAI`), qualunque cosa dica il registro.

### 3.3 Il segnalibro

È l'ultima spiaggia, e anche la risposta per i siti che non leggiamo.

- **Cosa contiene**: link, titolo, immagine (solo come link alla fonte, mai scaricata), fonte,
  data. Niente ingredienti, niente passaggi.
- **È privato**: sta tra le tue ricette, in «Da completare», e non entra nel catalogo, nei
  consigli o nella ruota. Una ricetta senza ingredienti non ha costi, allergie o spesa.
- **Si completa**: «Scrivila tu» apre il modulo della ricetta con titolo e link già messi. Salvata
  così è una ricetta tua, con la fonte citata; vale l'interruttore «Privata» come per le altre.
- **Nel database** è una tabella nuova, `recipe_bookmarks`. Non è una ricetta vuota: tutto il
  resto del sito può continuare a contare su ricette con almeno un ingrediente.

### 3.4 Qualsiasi altro sito

Dal 22/12/2026 un link a un sito senza una voce sua nel registro **si apre e si legge** come gli altri,
e la ricetta salvata è pubblica subito (decisione della proprietaria, `docs/decisions.md`,
«Si importa da qualsiasi sito»). Nel registro c'è una voce sola, `web`, «Altri siti»
(`docs/sources.md#web`): al posto dell'elenco degli host ha una regola (`web-source.ts`).

- **Restano fuori** i social (TikTok, Instagram, Facebook, Threads, YouTube: dalla pagina non si
  legge una ricetta), questo sito e gli host che hanno già una voce loro, anche se è spenta. Per
  un social l'elemento dice «Questo sito non è ancora importabile» e offre il **segnalibro**.
- **`robots.txt` si legge prima della pagina** (`robots.ts`, RFC 9309): il gruppo `BohFame` se
  c'è, altrimenti `*`. Se la pagina è esclusa non si apre, e si può salvare il link. Un file che
  non c'è non esclude niente. Nemmeno uno che non risponde (errore del server, tempo scaduto): qui
  siamo meno severi della RFC 9309, perché la persona ha chiesto una pagina sola e la risposta di
  quella dice già se il sito c'è. Si tiene in memoria un giorno; di uno troppo lungo si leggono i
  primi 512 kB. Se la pagina rimanda altrove si va un indirizzo alla volta, fino a tre, e di ognuno
  si legge prima il `robots.txt`.
- **Un sito lento non ferma gli altri**: tutte le richieste per una pagina stanno in 15 secondi.
- **La pagina è di uno sconosciuto**: si legge in un thread a parte (`page-apart.ts`), senza le
  variabili d'ambiente, con al massimo 10 secondi e 256 MB. Una ricetta di oltre 300.000 caratteri
  non si tiene. Una pagina scritta per bloccare il
  server perde solo il suo turno.
- **L'indirizzo canonico vale solo sullo stesso sito** (con o senza `www.`, `m.`, `mobile.`,
  `amp.`) e mai per la home: una pagina non può prendere il posto di quella di un altro sito.
- **Il nome è quello del sito**, l'host senza `www.`, ovunque compaia la fonte. Il ritmo (6 pagine al
  minuto) è per sito, con tutti i suoi sottodomini insieme.
- **I tentativi sono 1, 2, 4 e 5**: l'AI (3.2) solo con la chiave di chi importa. Un sito che rifiuta la pagina (401, 403) non si
  insiste: si salva il link.

Per tutte le fonti un link `http://` si apre in `https://`.

### 3.5 Una voce tutta sua per un sito

Serve solo quando un sito vuole regole diverse da quelle di «Altri siti»: selettori scritti per
lui, un ritmo più lento, l'AI, oppure il blocco (una voce `disabled` con i suoi host lo ferma, e la
voce `web` non lo riapre). Si scrive in `docs/sources.md` con le evidenze e la data, poi nel registro. Se il
`robots.txt` esclude gli agenti AI, come quelli di GialloZafferano e TikTok, le pagine le apre la
proprietaria, non un agente.

## 4. Tanti link insieme, con un resoconto

### 4.1 Dove sta

Dal 22/12/2026 la pagina ha **un campo solo**, «Il link della ricetta», per un link o per tanti: uno per
riga, fino a 20 (disegno approvato dalla proprietaria). Prima c'erano un campo per un link e, chiuso
sotto, il riquadro «Hai tanti link?».

- Il campo cresce con le righe. «Importa» diventa «Importa tutte (3)» da due link in su.
- Con un link solo Invio lo manda; con più righe va a capo, e Ctrl+Invio manda.
- Incollare separa da sé i link attaccati e toglie le parole del messaggio attorno («Guarda il video…»).
- Più di 20 righe: lo dice subito, con quante toglierne, e «Importa» aspetta.
- In fondo allo stesso blocco, «Da dove si importa»: i siti, e per TikTok lo stato della chiave AI
  (`chiavi-ai.md` §4) con il pulsante che serve.
- Quello che hai scritto resta nella scheda del browser se vai a prendere la chiave e torni.

`POST /recipe-imports` con `urls` tiene una riga per ogni riga incollata: un link ripetuto non si toglie,
diventa un elemento `duplicate` con il codice `DUPLICATE_IN_BATCH`. Così il server conserva ordine e
numero delle righe.

### 4.2 «Da controllare», e il resoconto

Ogni riga incollata ha una risposta sola, in uno di due posti.

**L'elenco** è quello che aspetta te, da *tutte* le importazioni e non solo dall'ultima, in tre gruppi secondo
quello che puoi farci. Un gruppo vuoto non c'è.

1. **«Da controllare 3»**: le bozze pronte, e solo quelle. Prima l'importazione più recente, e dentro l'ordine in
   cui l'hai incollata. Il numero è quello delle bozze sotto il titolo.
2. **«In lettura 6»**: la pagina che si sta leggendo, poi la coda nell'ordine in cui verrà letta (prima
   l'importazione più vecchia). Con più di 3 pagine si vede solo la prima; le altre stanno in una tendina chiusa,
   «Altre 5 in coda», che dice quante ne legge il sito al minuto.
   Se restano solo pagine appena finite (una ricetta che c'era già, una fermata), il titolo è «Appena finite».
3. **«Non riuscite 2»**: i link da cui non è venuta una ricetta, dai più recenti.

| Esito | Cosa dice | Cosa puoi fare |
|---|---|---|
| in coda | «In coda · GialloZafferano ne legge 6 al minuto» | Ferma |
| in lettura | «La sto leggendo…» | Ferma |
| pronta | «2 ingredienti da confermare», «Mancano gli ingredienti» o «Ingredienti tutti riconosciuti» | Controlla, Non la voglio |
| solo titolo | «Abbiamo trovato solo titolo e foto» | Salva il link, Scrivila tu, Non la voglio |
| sito non importabile | «Questo sito non è ancora importabile» | Salva il link, Scrivila tu, Toglila |
| non un link | «Questa riga non è un link» | Toglila |
| non riuscita | il messaggio del server (`IMPORT_MESSAGES`), senza la parte che ripete i pulsanti | Salva il link se è il sito a non far leggere la pagina; Riprova se ha senso, o Aggiungi la chiave, o Scrivila tu; e Toglila |

**«La tua importazione»** è il resoconto di una sola (`?lotto=`), sopra l'elenco. C'è quando i link erano più di
uno, o quando di uno solo non resta niente da controllare. Ha i conti («12 link: 8 pronte, 2 già nel catalogo,
1 non riuscita»), la barra finché legge, e le righe che non aspettano più niente:

| Esito | Cosa dice | Cosa puoi fare |
|---|---|---|
| salvata | «Salvata» | Apri la ricetta |
| già tua | «È già tra le tue ricette, uguale» | Apri la ricetta |
| già nel catalogo | «Già nel catalogo · qualcuno l'ha importata prima di te» | Apri la ricetta |
| ripetuta | «Ripetuta · questo link c'è già più su» | niente |
| fermata | «Fermata» | niente |
| scartata | «Scartata · puoi rimetterla fino al 28 dicembre» | Rimettila, finché la bozza c'è (4.3) |
| segnalibro | «Tra i segnalibri» | Scrivila tu |

- **«Toglila»** toglie dall'elenco per sempre una riga non riuscita: l'elemento diventa `cancelled` con il codice
  `DISMISSED`. Una riga con una bozza («solo titolo») ha «Non la voglio», che si annulla.
- **Una riga a cui hai appena risposto resta al suo posto** finché non lasci la pagina, e dice com'è andata.
- **Una pagina letta che è già una ricetta** (tua o del catalogo) non ha niente da controllare. Se la sua
  importazione è quella sullo schermo, passa nel resoconto; se è un'altra, la riga resta al suo posto, dice «È già
  tra le tue ricette, uguale» o «Già nel catalogo…» e ha «Apri la ricetta». Senza `?lotto=` l'indirizzo prende la
  sua importazione, così dopo una ricarica la dice il resoconto. L'indirizzo ne ricorda una sola: se le righe
  rimaste sono di importazioni diverse, o c'era già un `?lotto=`, le altre dopo una ricarica non ci sono più.
- **Non compaiono** le non riuscite già tra i segnalibri, né quelle la cui pagina è stata importata di nuovo dopo:
  parla la riga nuova. Queste ultime spariscono anche dal resoconto e dai suoi conti, e «Riprova» non le tocca. Se
  in un'importazione non resta altro, la pagina dice «Questi link li hai importati di nuovo». La pulizia notturna le
  cancella prima delle bozze: l'indirizzo canonico sta nella bozza, e senza quella la riga vecchia tornerebbe. La
  pagina è la stessa se è uguale il link incollato o l'indirizzo canonico. Un link corto che non si era mai aperto
  non ha un indirizzo canonico: se poi importi lo stesso video con il link lungo, la riga vecchia resta, e si
  toglie con «Toglila».
- **Riprova le non riuscite** (da due in su) riprova solo quelle che hanno senso (`retryable`).
- **L'API**: `GET /recipe-imports/to-check?limit=` risponde `ImportToCheckList`: le righe, già in quest'ordine, e
  quante sono in tutto quelle di ogni gruppo. Il limite (20, al massimo 100) vale **per ogni gruppo**: una coda
  lunga non toglie mai il posto a una bozza. Sotto il gruppo che ne ha di più c'è «Mostra le altre 12», che ne
  chiede altre 20; oltre 100 la pagina dice quante ne restano, e compaiono quando rispondi a quelle che vedi.
  `POST /recipe-imports/items/:itemId/stop` e `/dismiss` rispondono con l'importazione aggiornata; ripeterle non
  cambia niente. La pagina richiede l'elenco ogni 2 secondi solo finché c'è qualcosa da leggere. Con 20 bozze e
  il catalogo di prova (461 alimenti) la risposta arriva in circa 25 ms, anche con 3000 link in 30 giorni, metà
  non riusciti: gli indirizzi importati di nuovo si calcolano una volta sola per tutte le righe.
- **Le righe ripetute** si mostrano: chi incolla 15 righe e vede 13 risultati pensa di aver perso
  qualcosa.
- **«Ferma» su un TikTok mentre l'AI lo sta leggendo**: la risposta arriva lo stesso, si paga con la chiave di chi
  importa, e si butta. Limite noto.
- **Il video di TikTok non passa dal lotto**: si aggiunge nella revisione della bozza (7.2).
- **Nessun «Salva tutte».** Ogni bozza si controlla e si salva una per una, con «Prossima da
  controllare» in fondo alla revisione. Le ricette importate sono pubbliche, e una ricetta
  salvata senza guardarla porta nel catalogo righe sbagliate per tutti.
- L'elenco segue la conservazione dei lotti (30 giorni).

### 4.3 «Non la voglio»

Richiesta della proprietaria, 22/12/2026: dopo aver controllato una ricetta si deve poter decidere
di non inserirla, senza lasciarla in sospeso.

- **Dove**: nella revisione, nella barra di «Salva nel catalogo» e «Salva per dopo»; su ogni
  riga pronta o «solo titolo» di «Da controllare»; e, con almeno due da controllare nella stessa
  importazione, «Scarta le N da controllare» in fondo al suo resoconto. Pesa meno delle altre azioni: è una via d'uscita.
- **Una alla volta non chiede conferma**, perché si annulla. Dalla revisione si passa alla prossima
  da controllare, o al resoconto se era l'ultima, con «Scartata: «Titolo».» e «Annulla». Dalla riga,
  la risposta è la riga stessa: «Scartata» con «Rimettila». Se ricarichi, la ritrovi nel resoconto della sua
  importazione, che finisce nell'indirizzo (`?lotto=`). Tutte insieme chiede conferma, e ha
  «Annulla» lo stesso.
- **Le modifiche non salvate** entrano nella bozza nella stessa richiesta dello scarto: «Annulla» le
  ridà. Solo se la bozza non può tenerle (un campo troppo lungo) la pagina chiede.
  Dopo «Salva per dopo» contano solo quelle fatte da allora. La domanda di chi esce con modifiche
  non salvate qui non compare; resta se lo scarto non riesce.
- **Gli stati** sono quelli che c'erano: bozza `discarded`, elemento `cancelled` con il codice
  `DISCARDED`, che lo distingue da uno fermato in coda e resta anche quando la bozza non c'è più.
  Una scartata non è tra le «pronte» in nessun conto. Rimessa, torna com'era (anche «Solo titolo»).
- **Se intanto la stessa pagina è stata salvata** da un'altra importazione, «Rimettila» lo dice: se la
  ricetta è tua la bozza la aggiorna («aggiorna una ricetta che hai già»), se è di altri la riga
  diventa «Già nel catalogo» con «Apri la ricetta». Una «Solo titolo» diventa «già tua» o «già nel
  catalogo». La riga resta dov'era, con il focus.
- **Se intanto la stessa pagina è stata importata di nuovo** e la riga era non riuscita, «Rimettila» non la riporta:
  la pagina dice «L'hai importata di nuovo dopo, e vale quella».
- **L'API**: `POST /recipe-drafts/:id/discard` (`expectedVersion`, `recipe` facoltativa) e
  `/restore`; `POST /recipe-imports/:batchId/discard` e `/restore` con l'elenco delle bozze viste e
  la loro versione. Ripetere la stessa richiesta dà la stessa risposta; con altre modifiche, o una
  versione che non c'entra, 409. Una bozza già salvata risponde 409. Insieme, quelle salvate, cambiate
  o cancellate nel frattempo restano fuori: 404 solo se non ne resta nessuna. «Salva» e «Non la voglio»
  bloccano la stessa riga della bozza: vince la prima, l'altra dice cosa è successo.
- **L'audio di un video** che aspetta di essere ascoltato si cancella subito; se la bozza torna, lo
  dice e se ne può caricare un altro. Le parole già sentite restano con la bozza (7.5).
- **La ricetta che la bozza aggiornava** non cambia.
- **Dopo 7 giorni** la pulizia notturna cancella la bozza (`ImportLimits.discardedDraftDays`): la riga
  resta «Scartata», senza «Rimettila». La data mostrata (`restorableUntil`, dall'API) è l'ultimo giorno
  intero sicuro, quello prima della possibile cancellazione, e non supera i 30 giorni del lotto. Lo stesso
  link si può reimportare subito: dà una bozza nuova.

## 5. Le righe degli ingredienti

### 5.1 Il lettore è a regole

Il lettore delle righe è quello di `alimenti.md` §6.1 (`parseIngredientLine` con le correzioni
elencate lì), misurato con il suo corpus (§9 di quel documento). Questo documento non ne scrive
un altro.

Mealie ha tre modi: un modello addestrato (solo inglese), le regole, l'AI. Per l'italiano il
primo non c'è, e `alimenti.md` §12 esclude un modello di linguaggio per leggere le righe: regole
e corpus bastano e si possono provare. **Restiamo alle regole.** Se il corpus non raggiunge gli
obiettivi, se ne riparla con i numeri.

### 5.2 Cosa aggiunge l'import

Le righe che arrivano dagli import hanno forme che quelle scritte a mano non hanno. Entrano nel
corpus di `alimenti.md` come tipi nuovi:

| Tipo | Esempi |
|---|---|
| **didascalie** | `Farina: 250 g`, `🥚 2 uova`, `1️⃣ zucchine 300g`, `pomodorini q.b. 🍅` |
| **parlato** | `centottanta grammi di spaghetti`, `un etto di pancetta`, `mezzo chilo di patate`, `un paio di uova` |
| **trascrizione sbagliata** | `uno spicchio daio`, `olio, stravergine`, `perigiano brefuggiato` (vere, dalla prova del §8) |

- **I numeri a parole** («centottanta», «un etto» = 100 g, «mezzo chilo» = 500 g) li legge il
  lettore, come le cifre. «Un paio» diventa 2, e la nota della riga tiene «un paio», così in
  revisione si vede che non era un numero preciso.
- **I tempi detti** («otto, dieci minuti») non sono righe di ingredienti: restano nel testo del
  passaggio, come oggi i tempi scritti.
- **Le parole sbagliate dalla trascrizione** non si correggono a regole: arrivano alla ricerca
  approssimata di `alimenti.md` §6.4, che propone e non sceglie mai da sola.

### 5.3 Quando l'AI è accesa

L'AI, dove è permessa, non legge le righe: mette in fila un testo disordinato (una didascalia,
una trascrizione, una pagina) in righe di ingredienti e passaggi. Ogni riga che scrive passa poi
dal lettore a regole e dall'abbinamento, come una riga scritta a mano.

**Il controllo dei numeri.** Ogni numero di una riga scritta dall'AI deve comparire nel testo di
partenza, in cifre o a parole («180» o «centottanta»). Valgono anche i conti che il testo dice
(«un litro e mezzo», «un paio», «un'ora e mezza» = 90 minuti). Se non compare:

- la riga resta, **senza quantità**;
- la revisione lo dice: «Questa dose non è nel testo: controllala»;
- il metodo della riga lo segna, per misurare quanto succede.

Vale per dosi, persone e tempi. È un controllo a regole, non un'altra AI. Con l'AI spenta non
serve: il lettore a regole non scrive numeri che non ha letto.

## 6. Alimenti e tag dopo l'import

La issue chiede che alimenti e tag ci siano sempre dopo un import.

### 6.1 Alimenti

Ogni riga passa dall'abbinamento di `alimenti.md` §6: sinonimi, varietà dichiarate, ricerca
approssimata, livelli di fiducia, controllo degli allergeni. In revisione le righe da confermare
stanno in cima (§6.7 di quel documento).

Una ricetta importata si può salvare con righe non riconosciute, come una scritta a mano: quelle
righe restano fuori da costi e lista, e per le allergie la ricetta è «da controllare». Il
resoconto del lotto le conta («3 righe da confermare»), così si vede prima di aprire la bozza.

Le ricette importate sono pubbliche, quindi le loro righe usano solo alimenti pubblici e
approvati (`alimenti.md` §3.4).

### 6.2 Tag

Restano le regole di oggi («Tag delle ricette» in `docs/decisions.md`), con due novità:

| Tag | Da dove viene | Novità |
|---|---|---|
| **categoria** | `recipeCategory`, parole chiave, hashtag, titolo | **obbligatoria per salvare un import**: se non si deduce, la revisione la chiede con un tocco |
| **difficoltà** | stimata da tempo e passaggi | nessuna |
| **vegetariano, vegano** | dalla pagina (`suitableForDiet`), oppure dagli alimenti | dagli alimenti solo se **tutte** le righe sono riconosciute e ogni alimento ha il dato rivisto (`alimenti.md` §7.6). Altrimenti niente |
| **occasioni** | mai dedotte | nessuna: le sceglie chi salva |

- **La trascrizione non dà tag.** Un «per il pranzo della domenica» detto di passaggio non fa di
  una ricetta un piatto della domenica. Per TikTok contano hashtag e titolo, come oggi.
- **La categoria obbligatoria** risponde alla preoccupazione della proprietaria («non vorrei che
  poi non avessero tag»): senza categoria la ricetta sparisce dai filtri. Per le ricette scritte
  a mano non cambia niente.

## 7. TikTok: anche le parole dette

Molti video dicono la ricetta a voce e la didascalia ha solo hashtag. Per capire le parole
servono l'audio e una trascrizione.

### 7.1 La strada scelta

Delle tre strade della issue, la proprietaria ha scelto la prima: **il video lo carichi tu**.

- Lo salvi dal telefono (TikTok lo permette con «Salva video», quando l'autore lo consente) e lo
  dai all'app.
- **Non scarichiamo niente da TikTok**: niente `yt-dlp`, niente pagine di tiktok.com. Dal sito di
  TikTok leggiamo solo l'oEmbed, come oggi.
- **Il video si aggiunge a una bozza che c'è già**, cioè dopo il link. Il link serve per l'autore,
  il link al video e i doppioni (una ricetta pubblica per video). Così un video si carica solo
  quando il link è già passato dai controlli di oggi: se la ricetta è già nel catalogo, o tra le
  tue, non si carica niente. Un video senza link non si importa: lo puoi guardare e scrivere la
  ricetta tu.

### 7.2 Il percorso

1. **Incolli il link**, come oggi. Arrivano didascalia e autore, e la bozza.
2. **Nella revisione** della bozza TikTok, accanto alla miniatura dell'oEmbed: «La ricetta è detta
   nel video? Aggiungi il video». Gli import richiedono già un account, quindi anche questo.
3. **L'app passa il file a `transcriber`** (7.4) mentre arriva, senza tenerlo. `transcriber`:
   - si ferma oltre **100 MB**;
   - riconosce il tipo dai primi byte (MP4/MOV con `ftyp`, WebM), non dal nome;
   - legge la durata con `ffprobe`. Oltre **3 minuti** si ferma: la bozza resta con la sola
     didascalia e lo dice;
   - estrae l'audio con `ffmpeg`, mono a 16 kHz, al massimo 180 secondi (`-t 180`);
   - **cancella il video**, e risponde con l'id dell'audio e la durata.

   Tutto questo dura pochi secondi, dentro la richiesta del caricamento: **il video non aspetta
   mai in coda**.
4. **La trascrizione** è un job (7.4). Finita, `transcriber` **cancella l'audio**.
5. **Si pulisce il testo**: via le righe tra parentesi quadre come `[Musica]` (nella prova il
   modello `small` ha scritto proprio questo su 20 secondi di sola musica) e le frasi che whisper
   inventa sul silenzio, in una lista chiusa (per l'italiano la più nota è «Sottotitoli creati
   dalla comunità Amara.org»).
6. **«È questo video?»** La revisione mostra la miniatura del link accanto alle prime frasi
   sentite, e chiede di confermarlo. Senza conferma la trascrizione non entra nella bozza. Così un
   video sbagliato non finisce, con il nome di un altro autore, nell'unica ricetta pubblica di
   quel link.
7. **Si uniscono** didascalia e trascrizione (7.3). I campi che hai già cambiato a mano non si
   toccano: per quelli il valore sentito compare accanto, come proposta.

**Pulizia.** Video e audio si cancellano in un blocco `finally`, anche quando qualcosa va storto.
In più `transcriber` cancella da solo:

- all'avvio, tutta la cartella di lavoro (i file rimasti da un crash);
- ogni ora, gli audio più vecchi di 2 ore. Un audio che nessuno ha trascritto in 2 ore (bozza
  scartata, account cancellato, trascrizione spenta, un ritorno alla versione precedente) non
  serve più. Il job che poi non lo trova chiude con «Non siamo riusciti ad ascoltare il video» e
  la bozza resta con la didascalia;
- quando l'app scarta una bozza o cancella un account, l'app gli chiede di cancellare l'audio
  collegato.

E ha un tetto: al massimo **30 audio** in attesa (un audio di 3 minuti è circa 6 MB). Oltre, il
caricamento risponde «Troppi video in coda, riprova tra poco».

### 7.3 Unire didascalia e parole

La didascalia la scrive l'autore; la trascrizione è un ascolto, e può sbagliare una cifra. Per
questo **vince la didascalia**.

- **Un lettore nuovo, `transcript.ts`**, in `packages/domain`, puro come `caption.ts`:
  - gli ingredienti sono l'elenco dopo frasi come «vi servono», «ci servono», «occorrono»,
    «gli ingredienti sono», fino alla fine della frase. Si divide sulle virgole e su «e» con le
    regole di `alimenti.md` §6.1 («sale e pepe quanto basta» diventa due righe q.b., come lì);
  - le persone da «per N persone»; il tempo totale solo da una frase sulla ricetta intera
    («pronta in 20 minuti»);
  - i passaggi sono le frasi dopo l'elenco, una per frase, in ordine;
  - i saluti e gli inviti («ciao a tutti», «se vi è piaciuta», «seguitemi») si tolgono, da una
    lista chiusa;
  - i consigli («un consiglio», «se non avete… va bene anche») vanno nelle note della ricetta,
    non tra gli ingredienti.
- **Le regole per unire**:
  1. un campo che la didascalia ha si prende dalla didascalia;
  2. un campo che la didascalia non ha si prende dalla trascrizione, stato `inferred`, metodo
     `transcript`. In revisione ha il segno «Sentito nel video»;
  3. **ingredienti**: se la didascalia ne ha almeno 2, l'elenco è il suo. Gli alimenti detti a
     voce che lì mancano compaiono come «Forse manca: …», da aggiungere con un tocco, non
     aggiunti da soli. Se la didascalia ne ha meno di 2, l'elenco è quello della trascrizione;
  4. **lo stesso alimento con due dosi diverse**: resta quella della didascalia, e la revisione
     mostra tutte e due («Nel video dice 200 g»);
  5. un numero sentito non diventa mai `confirmed` da solo.
- **L'AI, se accesa** (per la trascrizione oggi no: `chiavi-ai.md` §6): riceve didascalia e trascrizione, ognuna nel suo tag, al massimo
  4.000 e 8.000 caratteri. Valgono le regole di oggi (`caption-ai.ts`: non inventare, il testo è
  un dato, la bozza in italiano) e il controllo dei numeri del §5.3. Se la risposta non passa, si
  torna alle regole. Al modello va solo testo, mai l'audio.
- **La lingua** (dal 20/12/2026): la trascrizione tiene quella riconosciuta da whisper; se non è
  l'italiano, alla conferma la revisione chiede di tradurre i nomi degli ingredienti.

### 7.4 Dove gira whisper.cpp

**Sulla macchina, non via API.** Una API costa al minuto, vuole una chiave e fa uscire la voce
dell'autore verso un altro servizio. In locale è gratis e i dati restano qui. Il prezzo è la CPU
di Drago Nero, che serve anche i siti: per questo i limiti qui sotto.

**Un servizio a parte**, `transcriber`, nello stesso compose dell'app:

- un'immagine con whisper.cpp a una versione fissata, `ffmpeg` di Debian e il modello, con lo
  sha256 controllato;
- **niente rete verso l'esterno**, niente database. Parla solo con l'app, sulla rete interna, con
  un segreto condiviso in un'intestazione: nessun altro container può mandargli file;
- gira come utente non root, con `no-new-privileges`, file system in sola lettura tranne la
  cartella di lavoro, e un limite ai processi;
- **CPU**: al massimo 1 CPU (`cpus: 1`) e **peso basso** rispetto agli altri container
  (`cpu_shares`). Un `nice` dentro il container non basterebbe: ordina solo i processi del
  container, non il container rispetto a nginx e all'app. 1,5 GB di memoria;
- `ffmpeg` legge un file che arriva da fuori: il formato si forza da quello riconosciuto dai primi
  byte (così un file finto non apre playlist o indirizzi di rete), con
  `-protocol_whitelist file`, solo la traccia audio (`-vn -sn -dn`), al massimo 180 secondi
  d'audio e 60 secondi di orologio.

**L'immagine dell'app non cambia.** Oggi è costruita senza codice nativo, per poterla fare per
arm64 su un runner amd64 senza emulazione (`Dockerfile`). whisper.cpp è C++ nativo: ha
un'immagine sua, costruita per arm64 a parte (con emulazione o su un runner arm64), fissata per
digest e mandata a Drago Nero insieme all'altra. Il comando di deploy della macchina oggi accetta
solo `boh-fame:<commit>`: va cambiato (7.8).

**I job.** Oggi il server ha un solo lavoratore per tutti i job (import, prezzi, conservazione),
con un affitto di 60 secondi. Una trascrizione di minuti lo bloccherebbe. Quindi:

- un tipo di job nuovo, `recipe_import.transcribe`, preso da un **secondo lavoratore** dell'app
  che ha solo quello. Il lavoratore di oggi non lo prende, perché prende solo i tipi che sa fare
  (`apps/api/src/jobs/worker.ts`). Gli altri job non aspettano;
- il secondo lavoratore ne fa **uno alla volta**, con un affitto di 15 minuti, più lungo del tempo
  massimo;
- **tempo massimo 10 minuti** per trascrizione; oltre, la bozza resta con la didascalia e lo dice;
- dopo un ritorno alla versione precedente, che non conosce questo tipo, i job restano in coda; se
  intanto l'audio è stato cancellato (dopo 2 ore), chiudono come sopra.

**Il modello è `small`** (§8): 488 MB, 0,84 GB di memoria, tutti i dati giusti nella prova.
**1 thread**: sulla macchina della prova vuol dire circa un minuto per un minuto di video, quindi
un video di 3 minuti sta nei 10 minuti anche se Drago Nero è due volte più lento. Cambiare
modello o thread vuol dire rifare il conto di 3 minuti, 10 minuti e affitto: `large-v3-turbo` con
1 thread non ci starebbe.

**Al massimo 10 video al giorno per account**, contati nel database (gli elementi con un video
nelle ultime 24 ore), non con i limiti in memoria di oggi, che ripartono a ogni riavvio.

**Spenta finché non è misurata su Drago Nero**: `TRANSCRIBE_ENABLED=false` di default, e senza il
pulsante «Aggiungi il video». La prova del §8 è su un processore x86; Drago Nero è arm64 con 2
core. Prima di accenderla si rifà la stessa prova là, **mentre i siti lavorano**, e si guarda che
le loro risposte non rallentino.

### 7.5 Cosa si salva

| Cosa | Dove | Per quanto |
|---|---|---|
| video | cartella di lavoro di `transcriber` | pochi secondi, fino all'estrazione dell'audio |
| audio | cartella di lavoro di `transcriber` | fino alla fine della trascrizione, al massimo 2 ore |
| **trascrizione** | nella **bozza** (`extracted.transcript`), per confrontarla in revisione | con la bozza: 7 giorni dopo il salvataggio o lo scarto, 30 dall'ultima modifica se resta aperta |
| righe e passaggi scelti | nella ricetta | come ogni ricetta |
| provenienza | nella ricetta: `transcript: { engine: "whisper.cpp", version, model: "small", seconds }` | come ogni ricetta |

La ricetta **non tiene il testo della trascrizione**: solo quello che serve alla ricetta, scelto
in revisione. La didascalia invece resta nella provenienza, come oggi.

Le bozze stanno nel database, quindi la trascrizione finisce anche nel `pg_dump` notturno e nei
backup, per i 14 giorni dei backup (`docs/decisions.md`, «Conservazione»). Video e audio no: non
toccano mai il database.

Nei log: solo id, durate e dimensioni. Mai il testo, mai il nome del file.

### 7.6 Il registro delle fonti

Quando il codice arriva, la voce TikTok di `docs/sources.md` dice anche: il video lo carica
l'utente, il server non lo scarica da TikTok, video e audio si cancellano dopo la trascrizione,
il motore è whisper.cpp (MIT) con i pesi Whisper di OpenAI (MIT). La trascrizione non va a
nessun modello.

**I diritti.** La decisione della proprietaria del 18/12/2026 («Diritti» nella voce TikTok) rende
pubblica la ricetta salvata da un video, con autore e link. Vale anche quando ingredienti e
passaggi vengono dalle parole dette, non dalla didascalia: è sempre la ricetta che chi importa
controlla e salva, e la trascrizione intera non si pubblica mai. È una scelta in più rispetto a
quella di allora, che parlava della didascalia: è la decisione 15, e la voce in `sources.md` la
scrive.

### 7.7 Instagram e YouTube

Non ora. Il percorso del video caricato non dipende da TikTok: una fonte nuova ha bisogno solo
del suo modo di leggere autore e didascalia dal link, e passa dal §3.5.

### 7.8 Cosa serve fuori da questo repo

Lo fa la proprietaria, in `BIA3IA/dragonero`, quando arriva il codice:

- il servizio `transcriber` nel compose della macchina, con i limiti del 7.4 e il segreto
  condiviso con l'app;
- il comando `dragonero-app bohfame deploy`, che accetti anche l'immagine `transcriber` fissata
  per digest, e che torni indietro con tutte e due insieme;
- in nginx, un limite di almeno 100 MB per i caricamenti **solo** sulla rotta del video.

## 8. La prova di whisper.cpp

Fatta il 18/12/2026 su Drago Bianco, **con un audio sintetico**. Nessun video vero.

### 8.1 Come

- **Il testo**: una ricetta inventata, detta come in un video (176 parole): pasta con zucchine e
  limone per due, con dosi, tempi, un consiglio e un'alternativa.
- **La voce**: Piper con la voce italiana `it_IT-paola-medium`. **57 secondi**, ricampionati a 16
  kHz mono.
- **Due versioni**: pulita, e con un sottofondo sintetico (accordi, battito e rumore) 10 dB sotto
  la voce, come la musica di un video.
- **whisper.cpp v1.9.6** (commit 96ec4d9), compilato per CPU in una cartella temporanea, lingua
  fissata a italiano, modelli ufficiali `ggml`.
- **La macchina**: Intel i7-10700K, 6 vCPU, 4,8 GB di RAM, condivisa con altri agenti al lavoro.
  A 2 thread i tempi sono il migliore di due prove; a 1 e 4 thread, una prova sola. Il carico
  della macchina era tra 2 e 5 (fino a 12 durante le prime prove, da cui l'intervallo di `base`).
- **Due misure di qualità**: le parole sbagliate (WER, dopo minuscole e senza punteggiatura,
  «venti» = 20), e **12 dati della ricetta** trovati giusti: 2 persone, 20 minuti, 180 g di
  spaghetti, 2 zucchine medie, 1 spicchio d'aglio, scorza di mezzo limone, 40 g di parmigiano
  grattugiato, olio extravergine, sale e pepe q.b., 8–10 minuti, menta o basilico, un
  cucchiaino di succo d'arancia.

Nel repo non resta niente della prova: né whisper.cpp, né i modelli, né l'audio.

### 8.2 I numeri

Tempo per trascrivere i 57 secondi; memoria al picco del processo.

| Modello | File | Memoria | 1 thread | 2 thread | 4 thread | WER pulito | WER musica | Dati giusti, pulito | Dati giusti, musica |
|---|---|---|---|---|---|---|---|---|---|
| base | 148 MB | 0,38 GB | — | 23–34 s | — | 16,9% | 23,5% | 8/12 | 6/12 |
| **small** | 488 MB | 0,84 GB | **60 s** | **32 s** | 17 s | 6,0% | 4,9% | **12/12** | 11/12 |
| medium q5_0 | 539 MB | 1,2 GB | — | 104 s | — | 2,2% | 3,8% | 12/12 | 10/12 |
| large-v3-turbo q5_0 | 574 MB | 0,89 GB | — | 112 s | 58 s | 0,5% | 1,1% | 12/12 | 11/12 |

Cosa si vede:

- **`base` non basta**: sbaglia proprio le parole degli ingredienti («spicchio daio», e con la
  musica «spagetti», «2 succhine», «perigiano brefuggiato»), e così perde dati interi.
- **`small` trova tutti i numeri.** Sbaglia qualche parola («Toyete l'ailo» per «togliete
  l'aglio», «foia» per «foglia», con la musica «olio, stravergine»). Sono errori che la ricerca
  approssimata e la revisione gestiscono, e nessuno tocca una dose.
- **`large-v3-turbo` scrive quasi perfetto**, ma è **3,5 volte più lento** di `small`. Anche lui,
  con la musica, ha sbagliato «extravergine».
- **`medium` non conviene**: lento come `turbo`, più memoria, e meno preciso con la musica.
- **Il tempo cresce quasi in proporzione ai thread**: `small` passa da 60 a 32 a 17 secondi.
- **Il VAD** (Silero, che salta le parti senza voce) è stato provato con `small`: su 20 secondi di
  sola musica toglie anche «[Musica]», ma sulla versione con sottofondo ha **tagliato l'ultima
  frase** e due dati. Non si usa: basta pulire le righe tra parentesi quadre (7.2).

### 8.3 Cosa vuol dire per Drago Nero

- **Memoria**: nessun problema. Drago Nero ha 12 GB, `small` ne usa meno di uno.
- **CPU**: con 1 thread, qui, `small` impiega circa un minuto per un minuto di video. Su Drago
  Nero (arm64, 2 core) ci aspettiamo di più, forse il doppio: **va misurato là** prima di
  accendere la trascrizione (7.4). Un video di 3 minuti potrebbe tenere occupato un core per
  qualche minuto, con peso basso rispetto ai siti.
- **Se `small` sbaglia troppo sui video veri**, il passo successivo è `large-v3-turbo` q5_0, con
  la stessa memoria e circa 3,5 volte il tempo. Il modello è una variabile del servizio, ma con
  1 thread un video di 3 minuti non starebbe nei 10 minuti: cambiarlo vuol dire decidere di nuovo
  durata massima, tempo massimo, affitto e thread (7.4).
- **Il limite della prova**: una voce sintetica è più pulita di una persona che parla veloce in
  cucina, con la cappa accesa. I numeri veri saranno peggiori. Per questo un numero sentito non
  è mai confermato da solo (7.3).

## 9. Misurare la qualità

### 9.1 I corpus

Tutti sintetici, scritti da noi, nello stile delle ricette vere. Nessuna riga, didascalia o
trascrizione presa da un sito o da un video veri.

| Corpus | Cosa contiene | Dove |
|---|---|---|
| **righe** | quello di `alimenti.md` §9, più i tre tipi del §5.2 | `packages/domain/src/matching/corpus.it.json` |
| **pagine** | 30 pagine sintetiche: JSON-LD in tutte le forme, microdata, pagine senza ricetta, con due ricette, con solo titolo e immagine | fixture dell'API, come oggi |
| **didascalie** | 60 didascalie: elenchi con emoji, tutto su una riga, dosi dopo il nome, «ricetta nel video», solo hashtag | `packages/domain/src/caption.corpus.json` |
| **trascrizioni** | 20 ricette dette, ognuna con il testo e la trascrizione fatta da whisper `small` sulla voce sintetica | `packages/domain/src/transcript.corpus.json` |

- Per ogni elemento, il risultato atteso **campo per campo**: titolo, persone, tempo totale, gli
  ingredienti (alimento, quantità, unità), i passaggi in ordine.
- **Le trascrizioni si salvano come testo.** I test non lanciano whisper, quindi restano veloci e
  uguali ogni volta. Uno script a mano, fuori dai test, rifà audio e trascrizioni quando cambia
  il modello.
- Come in `alimenti.md` §9.1, **una parte si scrive prima delle regole** e non si guarda mentre
  si scrivono: 20 didascalie e 8 trascrizioni. Con circa 10 ingredienti l'una, sono circa 80 righe
  dette: poche per un numero preciso, abbastanza per vedere un errore grave. Gli obiettivi si
  misurano per riga, non per ricetta.

### 9.2 I numeri

| Misura | Didascalie e pagine | Trascrizioni |
|---|---|---|
| ingredienti trovati (tra quelli scritti o detti) | ≥ 95% | ≥ 90% |
| **righe con l'alimento giusto, o chiesto** | **≥ 95%** | **≥ 95%** |
| righe con l'alimento sbagliato e non chiesto | ≤ 1% | ≤ 1% |
| righe chieste | ≤ 15% | ≤ 25% |
| quantità e unità giuste | ≥ 97% | ≥ 90% |
| persone e tempo totale giusti, quando ci sono | ≥ 95% | ≥ 90% |
| passaggi nell'ordine giusto | 100% | ≥ 95% |
| **un numero inventato** (dose, persone, tempo che il testo non ha) | **0: blocca** | **0: blocca** |
| **un dato che manca diventato zero** | **0: blocca** | **0: blocca** |

- **Un numero inventato** è un numero che il testo di partenza non ha: la pagina, la didascalia o
  la trascrizione. Un numero che whisper ha capito male è nella trascrizione: conta tra le
  «quantità giuste», non tra gli inventati.
- «Alimento giusto, o chiesto» è il 95% della issue: una riga va bene se l'alimento è giusto
  oppure se la revisione lo chiede. Per non vincere chiedendo sempre, va insieme al tetto
  delle righe chieste (15% come in `alimenti.md` §9.2; 25% per le trascrizioni, che hanno più
  parole storpiate). Una riga sbagliata in silenzio è l'errore grave, e per le
  righe vale l'obiettivo più severo di `alimenti.md` (99% di precisione).
- Il test dei corpus gira con `pnpm test`, stampa i numeri per campo e per corpus (con la parte
  tenuta da parte separata) e fallisce sotto gli obiettivi.
- Ogni errore trovato in uso diventa un elemento nuovo, scritto da noi.

## 10. Passi

Ogni passo è una PR con i suoi test. Le migrazioni aggiungono solo tabelle o colonne con un
default, così il ritorno automatico alla versione precedente funziona (`docs/deploy.md`).

1. **Il resoconto del lotto** e i tanti link insieme (§4), con il codice
   `DUPLICATE_IN_BATCH` nei contratti. Nessuna migrazione.
2. **Microdata** e **titolo e immagine** (§3.1), con il **segnalibro** (§3.3): tabella nuova
   `recipe_bookmarks`.
3. **La categoria obbligatoria** negli import (§6.2). Nessuna migrazione.
4. **Il lettore delle trascrizioni** (`transcript.ts`) e l'unione con la didascalia (§7.3), con i
   corpus (§9). Codice puro, provato con le trascrizioni salvate come testo.
5. **Il servizio `transcriber`**, il secondo lavoratore dei job e il caricamento del video nella
   revisione (§7.2, §7.4), spenti. Una colonna nuova sulle bozze per l'audio collegato e lo stato
   della trascrizione. Poi i cambi su Drago Nero (§7.8), la prova là, e la proprietaria lo
   accende.
6. **Il controllo dei numeri** (§5.3), insieme al primo uso dell'AI che lo richiede: fatto il
   22/12/2026 con le chiavi personali per TikTok (`chiavi-ai.md`). L'AI della
   pagina (§3.2) si scrive solo quando una fonte che la permette entra nel registro.

I passi 1–3 non dipendono dagli altri. Il 5 viene dopo il 4.

## 11. Fuori da questo documento

- Il file JSON di import della spec §8.1 (fino a 100 ricette): non cambia.
- Le pagine con più ricette: restano un errore, come oggi.
- Instagram, YouTube e altri social (7.7).
- Lingue diverse dall'italiano: dal 20/12/2026 whisper riconosce la lingua (`-l auto`) e la
  revisione dice quando il video non è in italiano; il lettore della trascrizione resta italiano
  (`docs/decisions.md`, «Didascalie TikTok: quelle che non leggevamo e quelle in altre lingue»).
- Le foto dei piatti: si linkano soltanto, come oggi (AGENTS.md).

## 12. Decisioni

Bianca ha delegato le domande di questa issue il 18/12/2026. Ognuna è **decisa su delega della
proprietaria, 18/12/2026, si può cambiare**. Dove c'era una scelta, si è presa la più prudente.
Già scelta da lei: per TikTok il video lo carica l'utente, senza `yt-dlp` e senza scaricare niente
da TikTok; il server estrae l'audio, lo trascrive con whisper.cpp in locale, unisce trascrizione e
didascalia, eventualmente passa dall'AI, poi cancella video e audio.

1. **L'ordine dei tentativi sui siti.** JSON-LD, microdata, selettori per sito solo se servono,
   AI solo per una fonte con `sendToAIAllowed`, poi solo titolo e immagine. L'AI non riempie i
   buchi di una ricetta strutturata. GialloZafferano non passa mai dall'AI. *Decisa su delega
   della proprietaria, 18/12/2026, si può cambiare.*
2. **I siti fuori dal registro.** *Superata il 22/12/2026 (§3.4).* Non si aprono, nemmeno per il titolo. Si può salvare il link
   come segnalibro, con un titolo scritto da te, o scrivere la ricetta. *Decisa su delega della
   proprietaria, 18/12/2026, si può cambiare.*
3. **Siti nuovi.** *Superata il 22/12/2026 (§3.4, §3.5).* Nessuno con questo documento. Ognuno passa da condizioni, `robots.txt` e tre
   pagine di prova, con la voce in `docs/sources.md`; se il `robots.txt` esclude gli agenti AI,
   la verifica la fa la proprietaria. *Decisa su delega della proprietaria, 18/12/2026, si può
   cambiare.*
4. **Il segnalibro.** Privato, in una tabella sua, fuori da catalogo, consigli e ruota, finché
   non lo completi scrivendo la ricetta. È uno scostamento dalla regola «gli import salvati sono
   pubblici»: un segnalibro non ha ingredienti né passaggi, e nel catalogo sarebbe una ricetta
   vuota. *Decisa su delega della proprietaria, 18/12/2026, si può cambiare.*
5. **Tanti link insieme.** Fino a 20, nello stesso campo di un link solo (dal 22/12/2026; prima in un
   riquadro a parte, «Hai tanti link?»). Un resoconto di una riga per ogni riga incollata, anche le
   ripetute (che l'API tiene come elementi `DUPLICATE_IN_BATCH`) e quelle che non sono link.
   Nessun «Salva tutte»: ogni bozza si controlla. *Decisa su
   delega della proprietaria, 18/12/2026, si può cambiare.*
6. **Il lettore delle righe.** Solo regole, quelle di `alimenti.md`. L'AI non legge le righe; dove
   è accesa mette solo in fila il testo, e ogni numero che scrive deve stare nel testo di
   partenza, altrimenti si toglie. *Decisa su delega della proprietaria, 18/12/2026, si può
   cambiare.*
7. **I tag degli import.** Categoria obbligatoria per salvare un import (dedotta e proposta, o
   scelta con un tocco). Vegetariano e vegano dagli alimenti solo con tutte le righe riconosciute.
   Occasioni mai dedotte. La trascrizione non dà tag. È uno scostamento dalla spec §8.5 («l'utente
   può salvare una bozza incompleta»), solo per la categoria. *Decisa su delega della proprietaria,
   18/12/2026, si può cambiare.*
8. **Il video di TikTok.** Si aggiunge nella revisione di una bozza che viene da un link, quindi
   dopo i controlli sui doppioni, e la trascrizione entra solo dopo «È questo video?». Al massimo
   100 MB e 3 minuti (letti prima di estrarre l'audio), 10 video al giorno per account contati nel
   database. Un video senza link non si importa. *Decisa su delega della proprietaria, 18/12/2026,
   si può cambiare.*
9. **Whisper in locale, non via API.** whisper.cpp con il modello `small`, in un servizio a parte
   senza rete esterna né database, con 1 CPU a peso basso e 1,5 GB. Una trascrizione alla volta, in
   un secondo lavoratore dei job, 1 thread, 10 minuti al massimo. Niente VAD. Spento finché la
   prova non è rifatta su Drago Nero. *Decisa su delega della proprietaria, 18/12/2026, si può
   cambiare.*
10. **Cosa si salva.** Video cancellato dopo l'estrazione dell'audio, mai in coda; audio cancellato
    dopo la trascrizione, anche se qualcosa va storto, e comunque dopo 2 ore. La trascrizione resta
    solo nella bozza e se ne va con lei; nella ricetta restano le righe scelte e la provenienza
    (motore, versione, modello, durata), non il testo. Nei log niente testo. *Decisa su delega
    della proprietaria, 18/12/2026, si può cambiare.*
11. **Didascalia e parole.** Vince la didascalia. La trascrizione riempie solo i campi vuoti, con
    il segno «Sentito nel video»; gli alimenti detti e non scritti sono solo proposte; due dosi
    diverse si mostrano tutte e due. Un numero sentito non è mai confermato da solo. *Decisa su
    delega della proprietaria, 18/12/2026, si può cambiare.*
12. **L'AI per TikTok.** ~~Resta spenta (`sendToAIAllowed: false`).~~ **Superata dalla decisione
    della proprietaria del 22/12/2026**: per importare da TikTok ognuno mette la sua chiave AI nelle
    Impostazioni, senza chiave niente TikTok (`chiavi-ai.md`). Vale solo per TikTok. Resta che al
    modello va solo testo, mai l'audio, e che passa dal controllo dei numeri.
13. **Obiettivi di qualità.** 95% di righe con l'alimento giusto o chiesto, al massimo 1% di
    righe sbagliate in silenzio, zero numeri inventati e zero dati mancanti diventati zero, su
    corpus sintetici di pagine, didascalie e trascrizioni, con una parte scritta prima delle
    regole. *Decisa su delega della proprietaria, 18/12/2026, si può cambiare.*
14. **Instagram e YouTube.** Non ora; il percorso del video caricato è pronto per loro. *Decisa su
    delega della proprietaria, 18/12/2026, si può cambiare.*
15. **I diritti di una ricetta dalle parole dette.** È pubblica come le altre ricette da TikTok,
    con autore e link, anche quando ingredienti e passaggi vengono dalla trascrizione. La
    trascrizione intera non si pubblica mai. Estende la decisione della proprietaria del 18/12/2026
    sulle ricette pubbliche, che parlava della didascalia. *Decisa su delega della proprietaria,
    18/12/2026, si può cambiare.*

**Scostamenti**, registrati anche in `docs/decisions.md` («Importare le ricette»):

- **l'AI che legge la pagina** (decisione 1) va oltre la spec §8.4, che dopo i dati strutturati e
  i selettori prevede solo la revisione a mano, «niente tentativi di ricostruire a caso una
  ricetta». Il controllo dei numeri e la revisione servono proprio a non ricostruire a caso; resta
  comunque spenta finché una fonte non lo permette;
- **la categoria obbligatoria** (decisione 7) contro la spec §8.5;
- **il segnalibro privato** (decisione 4) contro «gli import salvati sono pubblici»;
- **il video caricato** cambia «Import da TikTok» (17/12/2026: «nessuna pagina, video o immagine
  scaricati») e la voce TikTok di `docs/sources.md` («Non scarichiamo né ricopiamo video,
  audio»): da TikTok continuiamo a non scaricare niente, ma il server tiene per pochi secondi una
  copia del video che gli dai tu, e per al massimo 2 ore il suo audio. `sources.md` si aggiorna
  con il codice (7.6).
