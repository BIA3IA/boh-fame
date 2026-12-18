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
5. **TikTok con la voce**: carichi tu il video salvato dal telefono, insieme al link. Il server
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
  L'AI (`caption-ai.ts`) c'è ma è spenta: serve `ANTHROPIC_API_KEY` **e** `sendToAIAllowed` sulla
  fonte, e oggi `sendToAIAllowed` è `false` per tutte (`docs/decisions.md`, «Import da TikTok»).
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

Vale solo per una fonte del registro con `fetchAllowed`. Le altre non si aprono (§3.4).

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
   c'è (3.2). Oggi non vale per nessuna fonte.
5. **Solo titolo e immagine**: dai metadati della pagina (`og:title` o `<title>`, `og:image`,
   l'indirizzo canonico). La bozza propone un **segnalibro** (3.3).

Se a un passo la ricetta c'è ma è incompleta (manca il procedimento, mancano i tempi), ci si
ferma lì: la bozza dice cosa manca, come oggi. L'AI **non riempie i buchi** di una ricetta
strutturata. Mescolare i due farebbe sembrare della fonte un pezzo che la fonte non ha scritto.

Le pagine con più ricette restano come oggi (`MULTIPLE_RECIPES`).

### 3.2 L'AI che legge la pagina

Si costruisce solo quando una fonte che lo permette entra nel registro. Le regole sono già quelle
della didascalia, più tre:

- **Cosa parte**: solo il testo visibile della parte principale della pagina, senza HTML, script,
  immagini o commenti, al massimo 12.000 caratteri, dentro un tag e con l'istruzione di trattarlo
  come dato.
- **Ogni numero va controllato** (§5.3): un numero scritto dall'AI che non compare nel testo
  della pagina si toglie.
- **Ogni campo è dedotto**: stato `inferred`, metodo `ai-page`. Nella revisione una fascia dice
  «Letta dall'AI: controlla dosi e tempi con la pagina originale».

**GialloZafferano non ci passa mai**: le sue condizioni hanno una clausola sull'estrazione per i
sistemi AI (spec §8.2), e `sendToAIAllowed` resta `false`.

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

### 3.4 I siti che non sono nel registro

Un link a un sito che non conosciamo **non si apre**, nemmeno per leggere il titolo (spec §8.3:
una fonte non verificata non si recupera). L'elemento dice, come oggi, «Questo sito non è ancora
importabile», e offre due cose: **salvarlo come segnalibro**, con un titolo che scrivi tu, oppure
**scrivere la ricetta**.

### 3.5 Siti nuovi

Nessun sito nuovo entra con questo documento. Per aggiungerne uno:

1. la proprietaria lo nomina;
2. si leggono condizioni d'uso e `robots.txt`, e si guarda se tre pagine ricetta hanno JSON-LD o
   microdata. Se il `robots.txt` esclude gli agenti AI, come quelli di GialloZafferano e TikTok,
   la verifica la fa lei, non un agente;
3. si scrive la voce in `docs/sources.md`, con le evidenze e la data;
4. la fonte entra nel registro in `evaluating`, poi in `enabled`, con `sendToAIAllowed` deciso a
   parte.

Un buon candidato ha JSON-LD completo e condizioni che permettono l'uso privato su richiesta
dell'utente. Il lavoro per sito, con l'adapter che c'è, è una riga nel registro e qualche test.

## 4. Tanti link insieme, con un resoconto

### 4.1 Dove sta

La PR #55 fa della pagina «Importa» un campo per **un link alla volta**, come ha chiesto la
proprietaria. Il lotto non la cambia: sotto il campo c'è una riga chiusa, **«Hai tanti link?»**,
che apre un riquadro dove incollarne fino a 20, uno per riga. Così la pagina resta semplice per
il caso di tutti i giorni.

L'API non cambia: `POST /recipe-imports` con `urls`, come oggi.

### 4.2 Il resoconto

Una riga per ogni riga incollata, **nello stesso ordine**, anche per le righe che non sono link.
Ogni riga ha tre cose: cosa hai incollato (il link accorciato), cosa è successo, cosa puoi fare.

| Esito | Cosa dice | Cosa puoi fare |
|---|---|---|
| in coda | «In coda: GialloZafferano ne legge 6 al minuto» | aspettare o annullare |
| in lettura | «Sto leggendo la pagina» | annullare |
| pronta | «Pronta da controllare», più «3 righe da confermare» se ce ne sono | Controlla |
| salvata | «Salvata» | Apri |
| già tua | «È già tra le tue ricette, uguale» | Apri |
| già nel catalogo | «Qualcuno l'ha importata prima di te» | Apri |
| ripetuta | «Questo link c'è già più su» | niente |
| non un link | «Questa riga non è un link» | niente |
| sito non importabile | «Questo sito non è ancora importabile» | Salva come segnalibro, Scrivila tu |
| solo titolo | «Abbiamo trovato solo titolo e foto» | Salva come segnalibro, Scrivila tu |
| non riuscita | il messaggio di oggi (`IMPORT_MESSAGES`) | Riprova, se ha senso |

- In cima, i conti: «12 link: 8 pronte, 2 già nel catalogo, 1 non importabile, 1 non riuscita».
- **Riprova le non riuscite** riprova solo quelle che hanno senso (`retryable`), come oggi.
- **Le righe ripetute** oggi si tolgono in silenzio. Il resoconto deve mostrarle: chi incolla 15
  righe e vede 13 risultati pensa di aver perso qualcosa.
- **Nessun «Salva tutte».** Ogni bozza si controlla e si salva una per una, con «Prossima da
  controllare» in fondo alla revisione. Le ricette importate sono pubbliche, e una ricetta
  salvata senza guardarla porta nel catalogo righe sbagliate per tutti.
- Il resoconto si ritrova da «Da finire» (PR #55) finché il lotto ha bozze da controllare, e
  segue la conservazione dei lotti (30 giorni).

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
| **parlato** | `centottanta grammi di spaghetti`, `un etto di pancetta`, `mezzo chilo di patate`, `un paio di uova`, `otto, dieci minuti` |
| **trascrizione sbagliata** | `uno spicchio daio`, `olio, stravergine`, `parmigiano brefuggiato` (vere, dalla prova del §8) |

- **I numeri a parole** («centottanta», «un etto» = 100 g, «mezzo chilo» = 500 g) li legge il
  lettore, come le cifre. «Un paio» è 2, ma come stima.
- **Le parole sbagliate dalla trascrizione** non si correggono a regole: arrivano alla ricerca
  approssimata di `alimenti.md` §6.4, che propone e non sceglie mai da sola.

### 5.3 Quando l'AI è accesa

L'AI, dove è permessa, non legge le righe: mette in fila un testo disordinato (una didascalia,
una trascrizione, una pagina) in righe di ingredienti e passaggi. Ogni riga che scrive passa poi
dal lettore a regole e dall'abbinamento, come una riga scritta a mano.

**Il controllo dei numeri.** Ogni numero di una riga scritta dall'AI deve comparire nel testo di
partenza, in cifre o a parole («180» o «centottanta»). Se non compare:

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

Restano le regole di oggi («Tag delle ricette» in `docs/decisions.md`), con quattro aggiunte:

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
  dai all'app **insieme al link**.
- **Non scarichiamo niente da TikTok**: niente `yt-dlp`, niente pagine di tiktok.com. Dal sito di
  TikTok leggiamo solo l'oEmbed, come oggi.
- Il link serve per l'autore, il link al video e i doppioni (una ricetta pubblica per video). Un
  video senza link non si importa: lo puoi guardare e scrivere la ricetta tu.

### 7.2 Il percorso

1. **Carichi** link e file nella pagina «Importa» («Aggiungi il video, se la ricetta è detta a
   voce»). Solo chi ha un account: la trascrizione costa CPU, e un ospite non ha limiti propri.
2. **Il server controlla** il file mentre arriva: al massimo **100 MB**; il tipo si riconosce dai
   primi byte (MP4/MOV con `ftyp`, WebM), non dal nome. Il file va in una cartella di lavoro
   del servizio che trascrive (7.4), mai nel database, mai nei backup.
3. **L'oEmbed** si legge come oggi: didascalia, autore.
4. **L'audio**: `ffmpeg` estrae solo la traccia audio, mono a 16 kHz. Il **video si cancella
   subito dopo**. Se il video dura più di **3 minuti**, non si trascrive: la bozza usa solo la
   didascalia e lo dice.
5. **La trascrizione** con whisper.cpp (7.4). L'**audio si cancella subito dopo**.
6. **Si pulisce il testo**: via le righe tra parentesi quadre come `[Musica]` (nella prova il
   modello `small` ha scritto proprio questo su 20 secondi di sola musica) e le frasi che whisper
   inventa sul silenzio, in una lista chiusa (per l'italiano la più nota è «Sottotitoli creati
   dalla comunità Amara.org»).
7. **Si uniscono** didascalia e trascrizione (7.3), e si fa la bozza normale.

Video e audio si cancellano in un blocco `finally`, anche quando qualcosa va storto. All'avvio il
servizio svuota la cartella di lavoro, per i file rimasti da un crash.

### 7.3 Unire didascalia e parole

La didascalia la scrive l'autore; la trascrizione è un ascolto, e può sbagliare una cifra. Per
questo **vince la didascalia**.

- **Un lettore nuovo, `transcript.ts`**, in `packages/domain`, puro come `caption.ts`:
  - gli ingredienti sono l'elenco dopo frasi come «vi servono», «ci servono», «occorrono»,
    «gli ingredienti sono», fino alla fine della frase. Si divide sulle virgole e su «e» con le
    regole di `alimenti.md` §6.1 («sale e pepe quanto basta» resta una riga sola q.b. divisa in
    due alimenti);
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
- **L'AI, se accesa** (oggi no): riceve didascalia e trascrizione, ognuna nel suo tag, al massimo
  4.000 e 8.000 caratteri. Valgono le regole di oggi (`caption-ai.ts`: non inventare, il testo è
  un dato) e il controllo dei numeri del §5.3. Se la risposta non passa, si torna alle regole.
  Al modello va solo testo, mai l'audio.

### 7.4 Dove gira whisper.cpp

**Sulla macchina, non via API.** Una API costa al minuto, vuole una chiave e fa uscire la voce
dell'autore verso un altro servizio. In locale è gratis e i dati restano qui. Il prezzo è la CPU
di Drago Nero, che serve anche i siti: per questo i limiti qui sotto.

- **Un servizio a parte**, `transcriber`, nello stesso compose dell'app:
  - un'immagine con whisper.cpp a una versione fissata, `ffmpeg` di Debian e il modello, con lo
    sha256 controllato;
  - **niente rete verso l'esterno**, niente database: riceve il file dall'app sulla rete interna
    e risponde con il testo;
  - limiti del container: **1 CPU**, 1,5 GB di memoria, file system in sola lettura tranne la
    cartella di lavoro;
  - `ffmpeg` legge un file che arriva da fuori: il formato si forza da quello riconosciuto al
    passo 2 (così un file finto non apre playlist o indirizzi di rete), con
    `-protocol_whitelist file`, solo la traccia audio e un tempo massimo.
- **Così l'immagine dell'app non cambia.** Oggi è costruita senza codice nativo, per poterla fare
  per arm64 su un runner amd64 senza emulazione (`Dockerfile`). whisper.cpp è C++ nativo: sta
  meglio in un'immagine sua, costruita a parte.
- **Il modello è `small`** (§8): 488 MB, 0,84 GB di memoria, dati giusti nella prova.
- **Una trascrizione alla volta** su tutto il sito: un tipo di job a parte,
  `recipe_import.transcribe`, con un solo lavoratore. Gli import senza video non aspettano.
- **1 thread**, a priorità bassa (`nice 19`): un core resta ai siti. Sulla macchina della prova
  vuol dire circa un minuto per un minuto di video (§8).
- **Tempo massimo** 10 minuti per trascrizione; oltre, la bozza usa solo la didascalia.
- **Al massimo 10 video al giorno per account.**
- **Spenta finché non è misurata su Drago Nero**: `TRANSCRIBE_ENABLED=false` di default. La prova
  del §8 è su un processore x86; Drago Nero è arm64 con 2 core. Prima di accenderla si rifà la
  stessa prova là.

Cosa serve fuori da questo repo, e lo fa la proprietaria: il servizio nel compose di Drago Nero
(`BIA3IA/dragonero`), e in nginx un limite per i caricamenti di almeno 100 MB **solo** sulla
rotta del video.

### 7.5 Cosa si salva

| Cosa | Dove | Per quanto |
|---|---|---|
| video | cartella di lavoro di `transcriber` | fino all'estrazione dell'audio |
| audio | cartella di lavoro di `transcriber` | fino alla fine della trascrizione |
| **trascrizione** | nella **bozza** (`extracted.transcript`), per confrontarla in revisione | con la bozza: 7 giorni dopo il salvataggio, 30 se nessuno la guarda |
| righe e passaggi scelti | nella ricetta | come ogni ricetta |
| provenienza | nella ricetta: `transcript: { engine: "whisper.cpp", version, model: "small", seconds }` | come ogni ricetta |

La ricetta **non tiene il testo della trascrizione**: solo quello che serve alla ricetta, scelto
in revisione. La didascalia invece resta nella provenienza, come oggi.

Nei log: solo id, durate e dimensioni. Mai il testo, mai il nome del file.

### 7.6 Il registro delle fonti

Quando il codice arriva, la voce TikTok di `docs/sources.md` dice anche: il video lo carica
l'utente, il server non lo scarica da TikTok, video e audio si cancellano dopo la trascrizione,
il motore è whisper.cpp (MIT) con i pesi Whisper di OpenAI (MIT). `sendToAIAllowed` resta
`false`.

### 7.7 Instagram e YouTube

Non ora. Il percorso del video caricato non dipende da TikTok: una fonte nuova ha bisogno solo
del suo modo di leggere autore e didascalia dal link, e passa dal §3.5.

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
  qualche minuto, a priorità bassa.
- **Se `small` sbaglia troppo sui video veri**, il passo successivo è `large-v3-turbo` q5_0, con
  la stessa memoria e circa 3,5 volte il tempo. È una variabile del servizio, non un cambio di
  codice.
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
  si scrivono: 20 didascalie e 5 trascrizioni.

### 9.2 I numeri

| Misura | Didascalie e pagine | Trascrizioni |
|---|---|---|
| ingredienti trovati (tra quelli scritti o detti) | ≥ 95% | ≥ 90% |
| **righe con l'alimento giusto, o chiesto** | **≥ 95%** | **≥ 95%** |
| righe con l'alimento sbagliato e non chiesto | ≤ 1% | ≤ 1% |
| quantità e unità giuste | ≥ 97% | ≥ 90% |
| persone e tempo totale giusti, quando ci sono | ≥ 95% | ≥ 90% |
| passaggi nell'ordine giusto | 100% | ≥ 95% |
| **un numero inventato** (dose, persone, tempo che il testo non ha) | **0: blocca** | **0: blocca** |
| **un dato che manca diventato zero** | **0: blocca** | **0: blocca** |

- «Alimento giusto, o chiesto» è il 95% della issue: una riga va bene se l'alimento è giusto
  oppure se la revisione lo chiede. Una riga sbagliata in silenzio è l'errore grave, e per le
  righe vale l'obiettivo più severo di `alimenti.md` (99% di precisione).
- Il test dei corpus gira con `pnpm test`, stampa i numeri per campo e per corpus (con la parte
  tenuta da parte separata) e fallisce sotto gli obiettivi.
- Ogni errore trovato in uso diventa un elemento nuovo, scritto da noi.

## 10. Passi

Ogni passo è una PR con i suoi test. Le migrazioni aggiungono solo tabelle o colonne con un
default, così il ritorno automatico alla versione precedente funziona (`docs/deploy.md`).

1. **Il resoconto del lotto** e il riquadro «Hai tanti link?» (§4). Nessuna migrazione.
2. **Microdata** e **titolo e immagine** (§3.1), con il **segnalibro** (§3.3): tabella nuova
   `recipe_bookmarks`.
3. **La categoria obbligatoria** negli import (§6.2). Nessuna migrazione.
4. **Il lettore delle trascrizioni** (`transcript.ts`) e l'unione con la didascalia (§7.3), con i
   corpus (§9). Codice puro, provato con le trascrizioni salvate come testo.
5. **Il servizio `transcriber`** e il caricamento del video (§7.2, §7.4), spento. Una colonna
   nuova su `import_items` per sapere se c'è un video. Poi la prova su Drago Nero, poi la
   proprietaria lo accende.
6. **Il controllo dei numeri** (§5.3), insieme al primo uso dell'AI che lo richiede. L'AI della
   pagina (§3.2) si scrive solo quando una fonte che la permette entra nel registro.

I passi 1–3 non dipendono dagli altri. Il 5 viene dopo il 4.

## 11. Fuori da questo documento

- Il file JSON di import della spec §8.1 (fino a 100 ricette): non cambia.
- Le pagine con più ricette: restano un errore, come oggi.
- Instagram, YouTube e altri social (7.7).
- Lingue diverse dall'italiano: whisper gira con la lingua fissata.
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
2. **I siti fuori dal registro.** Non si aprono, nemmeno per il titolo. Si può salvare il link
   come segnalibro, con un titolo scritto da te, o scrivere la ricetta. *Decisa su delega della
   proprietaria, 18/12/2026, si può cambiare.*
3. **Siti nuovi.** Nessuno con questo documento. Ognuno passa da condizioni, `robots.txt` e tre
   pagine di prova, con la voce in `docs/sources.md`; se il `robots.txt` esclude gli agenti AI,
   la verifica la fa la proprietaria. *Decisa su delega della proprietaria, 18/12/2026, si può
   cambiare.*
4. **Il segnalibro.** Privato, in una tabella sua, fuori da catalogo, consigli e ruota, finché
   non lo completi scrivendo la ricetta. È uno scostamento dalla regola «gli import salvati sono
   pubblici»: un segnalibro non ha ingredienti né passaggi, e nel catalogo sarebbe una ricetta
   vuota. *Decisa su delega della proprietaria, 18/12/2026, si può cambiare.*
5. **Tanti link insieme.** Fino a 20, in un riquadro secondario «Hai tanti link?» sotto il campo
   per un link solo della PR #55. Un resoconto di una riga per ogni riga incollata, anche le
   ripetute e quelle che non sono link. Nessun «Salva tutte»: ogni bozza si controlla. *Decisa su
   delega della proprietaria, 18/12/2026, si può cambiare.*
6. **Il lettore delle righe.** Solo regole, quelle di `alimenti.md`. L'AI non legge le righe; dove
   è accesa mette solo in fila il testo, e ogni numero che scrive deve stare nel testo di
   partenza, altrimenti si toglie. *Decisa su delega della proprietaria, 18/12/2026, si può
   cambiare.*
7. **I tag degli import.** Categoria obbligatoria per salvare un import (dedotta e proposta, o
   scelta con un tocco). Vegetariano e vegano dagli alimenti solo con tutte le righe
   riconosciute. Occasioni mai dedotte. La trascrizione non dà tag. *Decisa su delega della
   proprietaria, 18/12/2026, si può cambiare.*
8. **Il video di TikTok.** Si carica insieme al link, solo con un account. Al massimo 100 MB, 3
   minuti trascritti, 10 video al giorno per account. Un video senza link non si importa. *Decisa
   su delega della proprietaria, 18/12/2026, si può cambiare.*
9. **Whisper in locale, non via API.** whisper.cpp con il modello `small`, in un servizio a parte
   senza rete esterna né database, con 1 CPU e 1,5 GB. Una trascrizione alla volta, 1 thread a
   priorità bassa, 10 minuti al massimo. Niente VAD. Spento finché la prova non è rifatta su
   Drago Nero. *Decisa su delega della proprietaria, 18/12/2026, si può cambiare.*
10. **Cosa si salva.** Video cancellato dopo l'estrazione dell'audio, audio cancellato dopo la
    trascrizione, anche se qualcosa va storto. La trascrizione resta solo nella bozza e se ne va
    con lei; nella ricetta restano le righe scelte e la provenienza (motore, versione, modello,
    durata), non il testo. Nei log niente testo. *Decisa su delega della proprietaria,
    18/12/2026, si può cambiare.*
11. **Didascalia e parole.** Vince la didascalia. La trascrizione riempie solo i campi vuoti, con
    il segno «Sentito nel video»; gli alimenti detti e non scritti sono solo proposte; due dosi
    diverse si mostrano tutte e due. Un numero sentito non è mai confermato da solo. *Decisa su
    delega della proprietaria, 18/12/2026, si può cambiare.*
12. **L'AI per TikTok.** Resta spenta (`sendToAIAllowed: false`). Se si accende, riceve didascalia
    e trascrizione come testo, mai l'audio, e passa dal controllo dei numeri. *Decisa su delega
    della proprietaria, 18/12/2026, si può cambiare.*
13. **Obiettivi di qualità.** 95% di righe con l'alimento giusto o chiesto, al massimo 1% di
    righe sbagliate in silenzio, zero numeri inventati e zero dati mancanti diventati zero, su
    corpus sintetici di pagine, didascalie e trascrizioni, con una parte scritta prima delle
    regole. *Decisa su delega della proprietaria, 18/12/2026, si può cambiare.*
14. **Instagram e YouTube.** Non ora; il percorso del video caricato è pronto per loro. *Decisa su
    delega della proprietaria, 18/12/2026, si può cambiare.*
