# Codice a barre

Progetto, non codice. Risponde alla issue #42 e serve a #33 (dispensa) e #34 (lista guidata).
Parte dal catalogo di alimenti e unità (#38, PR #47, `docs/algoritmi/alimenti.md`): le parole
«alimento» e «prodotto» hanno il significato che hanno lì.

Scansionare un codice a barre serve a tre cose:

1. **aggiungere un prodotto alla dispensa** senza scriverne nome e peso;
2. **spuntarlo dalla lista** della spesa mentre lo metti nel carrello;
3. **trovarne il prezzo** nel negozio che hai scelto.

Le parti tecniche stanno in fondo, in «Per chi scrive il codice».

## In breve

- **La fotocamera resta sul telefono.** Il codice si legge nel browser, e al nostro server arriva
  solo il numero, mai un'immagine.
- **Funziona su iPhone e su Android.** Dove il browser sa leggere i codici da solo (Chrome su
  Android) usiamo il suo lettore; altrove (iPhone, Firefox, la maggior parte dei computer)
  carichiamo una libreria, solo quando premi «Scansiona». **Puoi sempre scrivere il numero a
  mano.**
- **Dal numero al prodotto** si cerca in quest'ordine: i nostri prodotti, poi quelli delle catene,
  poi Open Food Facts, un database libero che dà nome, marca e quantità ma non i prezzi.
- **Dal prodotto all'alimento** («Passata di pomodoro Marca X 700 g» → passata, 700 g): lo
  proponiamo noi, tu confermi una volta e da lì in poi lo ricordiamo.
- **Un codice che nessuno conosce** non blocca niente: scrivi tu nome e quantità, e il prodotto
  resta tuo.

## Decisioni

La proprietaria ha delegato queste scelte. Sono scritte anche in `docs/decisions.md`.

1. **iPhone e Android, tutti e due.** Su iPhone il browser non legge i codici da solo, quindi la
   libreria di riserva (WebAssembly, §2.2) è obbligatoria, non un di più.
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
2. **Open Food Facts va bene per nomi e quantità dei prodotti, non per i prezzi** (non li ha). Lo
   usiamo con l'attribuzione che chiede la licenza e con una cache nostra, rispettando le loro
   regole d'uso (§3.4).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
3. **Nella prima versione non contribuiamo a Open Food Facts.** Non mandiamo prodotti nuovi né
   correzioni: un codice sconosciuto diventa un prodotto tuo, privato, solo da noi (§5).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*

## 1. Come si usa

**In dispensa.** In una dispensa c'è «Aggiungi con il codice». Inquadri il codice, il telefono
vibra (su Android) e compare una scheda:

> **Passata di pomodoro** · Marca X · 700 g
> Dati prodotto: Open Food Facts (ODbL)
> Alimento: **passata di pomodoro** ✓ — *cambia*
> Quantità: 700 g · Scadenza: *(scrivi la data stampata)*
> **Aggiungi alla dispensa**

La prima volta che vedi questo prodotto l'alimento è una proposta da confermare; dalla seconda è
già quello che hai scelto. Niente cambia nella dispensa finché non premi «Aggiungi» (spec §17.6:
ogni riconoscimento è una bozza da confermare).

**In lista.** In una lista c'è «Spunta con il codice». Scansioni il prodotto che hai in mano e la
riga giusta («passata di pomodoro, 700 g») si spunta. Se le righe possibili sono due, te le
mostriamo e scegli. Se non ce n'è nessuna, puoi aggiungerla come riga già spuntata. Una spunta
si può sempre togliere, come oggi.

**Il prezzo.** Sulla scheda del prodotto compare il prezzo nel negozio che hai scelto, se lo
conosciamo, con fonte e data come nel resto del sito. Se non lo conosciamo puoi scriverlo tu: resta
un prezzo tuo, «Inserito da te» (spec §11.6).

Servono un account (dispense e liste personali lo richiedono già) e il sito in HTTPS: il browser
apre la fotocamera solo lì.

## 2. Leggere il codice sul telefono

### 2.1 Cosa resta sul telefono

- Le immagini della fotocamera **non escono mai dal telefono**: non le salviamo, non le
  mandiamo, non le mostriamo a nessuno. Il codice si legge dentro il browser.
- Al server arriva **solo il numero**, per esempio `8001234567890`.
- La fotocamera si spegne appena il codice è letto, quando chiudi la finestra o quando passi a
  un'altra app.
- Il server non tiene una cronologia di cosa hai scansionato. Restano solo le cose che salvi tu
  (il lotto in dispensa, la spunta, la tua scelta dell'alimento).
- Il numero lo chiediamo noi a Open Food Facts, dal server. Loro vedono il nostro server, non te.

### 2.2 Quale lettore

Il browser può avere un lettore suo, l'API `BarcodeDetector`. Lo stato a dicembre 2026:

| Browser | Lettore del browser | Cosa usiamo |
|---|---|---|
| Chrome su Android | sì (serve Google Play Services) | quello del browser |
| Samsung Internet | sì | quello del browser |
| Chrome ed Edge su Mac e ChromeOS | sì | quello del browser |
| Chrome ed Edge su Windows e Linux | non garantito: il sito di Chrome lo dà solo per macOS, ChromeOS e Android | la libreria |
| Safari su iPhone e iPad (e ogni browser su iPhone, che usa lo stesso motore) | **no**: c'è dalla 17, ma spento di default | la libreria |
| Safari su Mac | no, spento di default | la libreria |
| Firefox | no | la libreria |

Quindi **la regola è semplice**: chiediamo al browser se il suo lettore c'è e se legge i codici
dei prodotti (EAN-13, EAN-8, UPC). Se sì lo usiamo; altrimenti carichiamo la libreria.

**La libreria** è `barcode-detector` (licenza MIT), che offre lo stesso `BarcodeDetector` del
browser ma lo fa con ZXing-C++ compilato in WebAssembly (`zxing-wasm`, MIT). È mantenuta (ultima
versione l'11/12/2026), legge EAN-13, EAN-8, UPC-A e UPC-E, e ha la stessa interfaccia del lettore
del browser: il resto del codice non sa quale dei due sta usando. Le alternative guardate:

| Libreria | Perché no |
|---|---|
| `@zxing/library`, `@zxing/browser` | ZXing riscritto in JavaScript, più lento; la libreria stessa si dichiara in sola manutenzione |
| `html5-qrcode` | pensata per i QR, con la sua interfaccia grafica; non la vogliamo (regole di `docs/design.md`) |
| `@ericblade/quagga2` | buona per i codici lineari, ma solo quelli; più codice da mantenere e un'API diversa |

### 2.3 Scrivere il numero a mano

C'è **sempre**, accanto al pulsante della fotocamera, e da solo quando la fotocamera non c'è o è
negata.

- Un campo numerico (sul telefono si apre il tastierino dei numeri). Accetta 8, 12 o 13 cifre, con o
  senza spazi.
- Controlla subito l'ultima cifra, che nei codici a barre è un controllo delle altre: se non torna
  dice «L'ultima cifra non torna: ricontrolla il numero» prima di chiedere al server.
- Serve anche quando il codice è rovinato, sotto una piega o troppo lucido.

### 2.4 Quando la fotocamera non va

| Cosa succede | Cosa vedi |
|---|---|
| Hai negato il permesso | «Per leggere il codice serve la fotocamera. Puoi riattivarla dalle impostazioni del browser, o scrivere il numero qui sotto.» |
| Non c'è una fotocamera (computer) | solo il campo per scrivere il numero |
| La libreria non si scarica (rete) | «Non riesco a caricare il lettore: scrivi il numero qui sotto.» |
| Dopo 20 secondi non legge niente | un suggerimento: avvicina, inclina per togliere i riflessi, oppure scrivi il numero |

## 3. Dal codice al prodotto

### 3.1 Il numero

Prima di cercarlo, il numero si controlla e si mette in una forma sola:

- **cifra di controllo**: un numero con l'ultima cifra sbagliata non si cerca;
- **forma unica**: un UPC americano a 12 cifre è lo stesso prodotto dell'EAN a 13 cifre con uno
  zero davanti, quindi diventa quello. Il formato corto UPC-E si espande. Un EAN-8 resta a 8 cifre;
- **codici di negozio**: i numeri che cominciano con **2** (e con 02 e 04) li assegna il singolo
  negozio, per esempio ai prodotti pesati al banco, e spesso contengono il peso o il prezzo. Lo
  stesso numero in due catene è un prodotto diverso. Questi **non** li mandiamo a Open Food Facts e
  non li confrontiamo tra catene: valgono solo per te (§5);
- **cose che non sono cibo**: libri (978, 979), riviste (977), buoni sconto (98, 99). Diciamo che
  non è un prodotto alimentare, e non cerchiamo.

### 3.2 L'ordine della ricerca

| Passo | Dove | Cosa dà | Prezzo? |
|---|---|---|---|
| 1 | **La nostra tabella**: i prodotti tuoi (§5), poi quelli del nostro catalogo e le associazioni riviste a mano | nome, marca, confezione già controllati, e spesso l'alimento | se ne abbiamo uno |
| 2 | **Le catene**: i prodotti che gli adapter delle catene (Open Prices, Esselunga in PR #48, quelle che verranno da #28) hanno già portato da noi con quel codice | nome e confezione come li dice la catena | **sì**, quello della catena |
| 3 | **Open Food Facts** | nome, marca, quantità, categorie, allergeni | no |

Ci si ferma al primo passo che riconosce il prodotto; i prezzi del passo 2 si cercano comunque
(§7).

**Le catene oggi non si interrogano dal vivo.** L'adapter Esselunga legge una scheda per il codice
Esselunga a 6 cifre, non per il codice a barre, e solo per i prodotti approvati (PR #48); Open Prices
legge una volta al giorno i codici approvati. Al passo 2 quindi guardiamo solo quello che è già nel
nostro database. Una catena che un giorno permetta di cercare per codice a barre, con le evidenze
in `docs/sources.md`, potrà aggiungersi come ricerca dal vivo senza cambiare il resto.

### 3.3 Open Food Facts, in parole semplici

Open Food Facts è un database di prodotti alimentari scritto da volontari, libero e gratuito.
Dà nome, marca, quantità, categorie, ingredienti e allergeni dichiarati. **Non dà prezzi.** Non è
sempre giusto: lo dicono loro («fornito volontariamente», senza garanzie). Per questo:

- quello che arriva da lì è una **proposta**: lo vedi prima di salvarlo e puoi correggerlo;
- gli **allergeni** che dichiara li mostriamo come informazione («Secondo Open Food Facts contiene:
  latte, frutta a guscio»), ma non decidono niente da soli: per le ricette valgono gli allergeni
  dell'alimento (catalogo, §7.1) e non se ne toglie mai uno;
- le **foto** dei prodotti non le mostriamo e non le copiamo.

### 3.4 Le loro regole, e come le rispettiamo

Lette il 18/12/2026 nella documentazione dell'API e nelle condizioni d'uso (indirizzi in §11).

| Regola di Open Food Facts | Cosa facciamo |
|---|---|
| Lettura senza account, ma «usate sempre uno User-Agent vostro» nella forma `NomeApp/Versione (contatto)` | `BohFame/<versione> (<contatto>)`; il contatto lo sceglie la proprietaria (§12) |
| Al massimo **15 letture di prodotto al minuto** per indirizzo IP; chi esagera può essere bloccato | noi ne facciamo **al massimo 10 al minuto**, per tutto il sito, e una alla volta |
| «1 chiamata = 1 scansione vera di una persona»; niente raccolte massive con l'API | chiediamo solo quando qualcuno scansiona o scrive un codice; mai in anticipo, mai a lotti |
| Per tanti prodotti usare gli export giornalieri, non l'API | non ci serve: siamo pochi. Se un giorno servisse, export e non API |
| Mentre si prova, usare il server di prova `world.openfoodfacts.net` | in sviluppo si usa quello; nei test non si chiama nessuno (§G dell'appendice) |
| Licenza **ODbL** per il database, DbCL per i singoli dati, CC BY-SA per le foto | attribuzione su ogni prodotto, niente foto, dati di Open Food Facts tenuti separati (sotto) |
| Attribuzione: citare la licenza e Open Food Facts con un link, anche alla pagina del prodotto | sulla scheda: «Dati prodotto: Open Food Facts, licenza ODbL» con il link alla pagina del prodotto; in /fonti una riga fissa |
| «Non mescolate i dati di Open Food Facts con dati di prodotto di altre fonti» | un prodotto di Open Food Facts è una riga sua; non lo fondiamo con la riga dello stesso codice di una catena, né con i tuoi dati |

**La lettura della licenza** è la stessa già scritta per Open Prices in `docs/sources.md`
(«Licenza e come la rispettiamo»): mostrare a una persona un prodotto con l'attribuzione è un uso
del database («Produced Work»), non la pubblicazione di un database derivato. Il nostro legame
prodotto → alimento è scritto da noi. Se un giorno pubblicassimo un'esportazione con quei prodotti,
la parte di Open Food Facts andrebbe rilasciata sotto ODbL.

**Prima di accenderla** la fonte va in `docs/sources.md` con le evidenze. La bozza della voce è
nell'appendice (§F); la aggiunge la PR che scrive l'adapter.

### 3.5 La nostra cache

Ogni prodotto letto da Open Food Facts resta da noi, così la seconda scansione dello stesso codice
non li disturba e risponde subito.

- **Prodotto trovato**: vale 30 giorni. Dopo, alla prossima scansione lo richiediamo; se non
  rispondono usiamo la copia che abbiamo, con la sua data.
- **Prodotto che non hanno**: lo ricordiamo per 7 giorni, poi riproviamo (qualcuno può averlo
  aggiunto nel frattempo).
- **Errore o troppe richieste**: non si ricorda niente; ti diciamo che adesso non riusciamo a
  chiedere e ti proponiamo di scrivere tu nome e quantità.
- Nella cache c'è solo il prodotto (codice, nome, marca, quantità, categorie, allergeni, data),
  **mai chi l'ha cercato**.

## 4. Dal prodotto all'alimento

Il prodotto è una confezione con una marca; la spesa, la dispensa e le ricette lavorano sugli
alimenti (catalogo, §1). Il legame si cerca così, e ci si ferma al primo che risponde:

1. **La tua scelta di prima** per questo prodotto. È la regola «conferma una volta».
2. **Un legame pubblico** già rivisto (`product_matches` pubblico, associazioni approvate delle
   catene).
3. **La categoria di Open Food Facts**, attraverso una tabella scritta da noi, corta e rivista:
   `en:tomato-passatas` → passata di pomodoro, `en:whole-milks` → latte intero. Solo categorie
   precise; una categoria larga («salse») non propone niente.
4. **Il nome del prodotto** letto con l'abbinatore del catalogo (catalogo, §6), togliendo marca e
   quantità. Solo per sinonimo o varietà dichiarata, mai per ricerca approssimata da sola: quella
   propone candidati, non sceglie.

Poi:

- **Si propone e basta.** La prima volta l'alimento proposto è già scelto e basta un tocco per
  confermarlo o cambiarlo. Senza proposta scegli tu da una ricerca negli alimenti.
- **Una volta confermato, lo ricordiamo per te**: la prossima scansione dello stesso prodotto va
  dritta all'alimento. Puoi cambiarlo quando vuoi; la scelta nuova sostituisce la vecchia.
- **La tua scelta vale solo per te** (spec §9.6). Quando due persone diverse scelgono lo stesso
  alimento per lo stesso prodotto, il legame compare come proposta nella coda dell'operatrice, come
  i sinonimi (catalogo, §3.4). Non diventa mai pubblico da solo.
- **Allergeni**: se Open Food Facts dichiara un allergene che l'alimento proposto non ha (per
  esempio un pesto con anacardi e l'alimento «pesto» senza frutta a guscio), non proponiamo niente
  e lo diciamo: «Questo prodotto dichiara frutta a guscio; "pesto" non la contiene». È la stessa
  regola del catalogo (§6.5). Una scelta fatta dopo l'avviso vale per quella volta e **non si
  ricorda**.
- **La quantità** viene dal prodotto: la quantità netta («700 g») diventa quella del lotto. Se il
  prodotto ha un peso sgocciolato (ceci in scatola), quello serve alle ricette (catalogo, §11). Se
  la quantità non c'è o non si legge («1 confezione»), il lotto è «presente, quantità ignota»: mai
  uno zero o un numero inventato.
- **Peso variabile** (un pezzo di formaggio al banco, prefisso 2): la quantità la scrivi tu.

## 5. Codici sconosciuti

Se nessuno dei tre passi conosce il codice:

- ti chiediamo **nome**, **marca** (se vuoi) e **quantità** della confezione, e l'alimento come al
  §4;
- nasce un **prodotto tuo, privato**, con quel codice. Lo vedi solo tu; la prossima volta che lo
  scansioni lo troviamo al passo 1;
- **non lo mandiamo a Open Food Facts** (Decisione 3). Chi vuole può aggiungerlo da sé sul loro
  sito o con la loro app, con un account suo; noi non lo facciamo per te;
- se più avanti Open Food Facts lo conosce, il tuo prodotto resta com'è: ha la precedenza perché
  l'hai scritto tu.

Lo stesso vale per i codici di negozio (prefisso 2), che non cerchiamo fuori.

## 6. Spuntare dalla lista

- Dal prodotto si arriva all'alimento (§4). Poi si cercano nella lista le **righe da comprare con
  quell'alimento**, o con un genitore che lo accetta: «latte» si spunta con un latte intero
  (catalogo, §3.2).
- **Una riga sola**: si spunta. **Più righe**: scegli tu. **Nessuna**: «Non è in lista. Lo
  aggiungo come già preso?».
- Le righe **scritte a mano** («tovaglioli») non hanno un alimento (spec §15.1): si propongono solo
  se il loro testo è proprio un sinonimo dell'alimento; altrimenti scegli tu.
- La spunta usa la stessa operazione di oggi, che dice lo stato voluto e non inverte mai (spec
  §15.2). Con la spunta si ricorda anche **il prodotto preso davvero**: servirà a «Aggiungi gli
  acquisti alla dispensa» (spec §10.5), che resta un passo a parte e confermato.
- La quantità non si confronta: se la lista dice 1,4 kg di passata e scansioni una bottiglia da
  700 g, la riga si spunta lo stesso, e la quantità presa si vede accanto. Contare le confezioni
  viene dopo, con #34.
- Nelle liste di gruppo può scansionare chi ha un account; gli altri spuntano a mano, come oggi.

## 7. Trovare il prezzo

- Il prezzo è **di un prodotto in un negozio**, mai solo di un codice (spec §22.5). Dopo la
  scansione cerchiamo i prezzi di tutti i prodotti con quel codice (i nostri, quelli delle catene)
  nel negozio scelto in quel momento: quello della lista, o quello delle tue impostazioni.
- Si vedono come nel resto del sito: fonte, data, «stima», offerte con le loro condizioni. Un prezzo
  vecchio resta visibile ma non prova un budget (spec §11.7).
- **Lo stesso codice è lo stesso prodotto** in tutte le catene: lo garantisce il sistema dei codici
  a barre, tranne per i codici di negozio (§3.1), che non si confrontano mai. Se la confezione che
  dice la catena è diversa da quella che sappiamo (500 g contro 700 g), il prezzo si mostra con un
  avviso e non entra nei conti finché qualcuno non controlla.
- **Nessun prezzo**: «Non sappiamo il prezzo qui. Lo scrivi tu?». Resta tuo e privato, «Inserito da
  te», legato a negozio e data (spec §11.6).
- Open Food Facts non dà prezzi, e nessuna scansione chiede prezzi a una catena dal vivo (§3.2).

## 8. Quanto pesa sul sito

| Cosa | Peso | Quando si scarica |
|---|---|---|
| Il pulsante e la finestra del lettore | pochi kB | con la pagina della dispensa o della lista |
| Il lettore del browser (Android) | **niente** | è già nel browser |
| La libreria: JavaScript | ~67 kB, **~18 kB compressi** | solo quando premi «Scansiona», e solo se il browser non ha un lettore suo |
| La libreria: WebAssembly (solo lettura) | **~959 kB**, **~414 kB compressi** con gzip | come sopra |

Misurati su `barcode-detector` 3.2.6 e `zxing-wasm` 3.1.9 il 18/12/2026. Per confronto, oggi il
pacchetto principale del sito è di circa 120 kB compressi (`docs/decisions.md`, «Pacchetto del
sito»).

- **Niente nel pacchetto principale.** La home e le altre pagine non scaricano un byte in più.
- **Si scarica una volta.** Il file ha un nome con l'impronta del contenuto e il server lo dichiara
  immutabile per un anno: dalla seconda volta arriva dalla cache del telefono.
- **Dal nostro server, non da un CDN.** La libreria di default scarica il WebAssembly da jsDelivr;
  noi lo serviamo noi, così nessun terzo vede chi apre il lettore e le regole di sicurezza del sito
  restano strette.
- Mentre la fotocamera si accende, la libreria si scarica in parallelo: su una rete normale è pronta
  quando l'immagine compare.

## 9. Limiti

- Al più **30 ricerche di codice al minuto per persona**, come le altre azioni (spec §23.6).
- Verso Open Food Facts **10 al minuto per tutto il sito** (§3.4). Se il limite è raggiunto, il
  prodotto si cerca nella nostra tabella e nelle catene, e per il resto ti chiediamo di riprovare
  tra poco o di scrivere tu i dati.
- Se Open Food Facts risponde «troppe richieste» o è giù, per 10 minuti non lo chiamiamo più e lo
  diciamo all'operatrice nello stato delle fonti.

## 10. Fuori da questo documento

- Codici QR, scontrini e foto del frigo (spec §17.6: un'altra funzione).
- Contribuire a Open Food Facts (Decisione 3).
- Prezzi delle catene cercati dal vivo per codice a barre (§3.2).
- Leggere peso e prezzo dentro i codici dei prodotti pesati (prefisso 2).
- Contare le confezioni rispetto alla quantità in lista (#34).
- Funzionare senza rete: senza connessione si può solo scrivere il numero, e la ricerca aspetta
  (spec §15.5).

## 11. Fonti consultate (18/12/2026)

- MDN, `BarcodeDetector`: <https://developer.mozilla.org/en-US/docs/Web/API/BarcodeDetector> —
  «Limited availability», «Experimental», solo in contesti sicuri (HTTPS).
- MDN, Barcode Detection API (formati, disponibile nei Web Worker):
  <https://developer.mozilla.org/en-US/docs/Web/API/Barcode_Detection_API>
- Can I use, `BarcodeDetector`: <https://caniuse.com/mdn-api_barcodedetector> — Chrome per Android e
  Samsung Internet sì; Chrome ed Edge desktop parziale; Firefox no; Safari macOS e iOS «Disabled by
  default» dalla 17.0.
- Chrome for Developers, Shape Detection API:
  <https://developer.chrome.com/docs/capabilities/shape-detection> — «Barcode detection is available
  on macOS, ChromeOS, and Android», «Google Play Services are required on Android», «not something
  guaranteed to be available from the platform for every user».
- Specifica WICG: <https://wicg.github.io/shape-detection-api/> — non è uno standard W3C; l'elenco
  dei formati dipende dalla piattaforma.
- Posizioni dei motori: WebKit «support» (che non dice niente sull'implementazione)
  <https://github.com/WebKit/standards-positions/issues/174>; Mozilla «defer»
  <https://github.com/mozilla/standards-positions/issues/21>.
- `barcode-detector`: <https://github.com/Sec-ant/barcode-detector> e `zxing-wasm`:
  <https://github.com/Sec-ant/zxing-wasm> (README, sezione «Configuring `.wasm` Serving»; versioni
  e licenze da npm; pesi misurati sui pacchetti).
- MDN, CSP `script-src` e `'wasm-unsafe-eval'`:
  <https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src>;
  supporto <https://caniuse.com/mdn-http_headers_content-security-policy_script-src_wasm-unsafe-eval>
  (Safari e iOS dalla 16, Chrome dalla 97, Firefox dalla 102).
- MDN, `getUserMedia` (solo contesti sicuri; Permissions-Policy `camera`):
  <https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia>; supporto
  <https://caniuse.com/stream> (Safari iOS dalla 11); WebAssembly <https://caniuse.com/wasm> (Safari
  iOS dalla 11).
- Open Food Facts, introduzione all'API (limiti, User-Agent, server di prova):
  <https://openfoodfacts.github.io/openfoodfacts-server/api/>; tutorial
  <https://openfoodfacts.github.io/openfoodfacts-server/api/tutorial-off-api/>; cache locale
  <https://openfoodfacts.github.io/openfoodfacts-server/api/tutorials/creating-a-local-cache-of-open-food-facts-data/>
  («Do not mix OFF data with external product data»); dati e licenze
  <https://world.openfoodfacts.org/data> («1 API call = 1 real scan by a user»); condizioni d'uso
  <https://world.openfoodfacts.org/terms-of-use>; elenco dei campi
  <https://static.openfoodfacts.org/data/data-fields.txt>. Una lettura di prova di un prodotto noto e
  di un codice inesistente per vedere la forma delle risposte (§E dell'appendice).
- GS1, guida di stile, §2.18 «GS1 prefix 952 for examples» (prefisso riservato agli esempi, per i
  codici dei test): <https://gs1.org/standards/gs1-style-guide/current-standard>. Le pagine GS1 sui
  prefissi e sulla cifra di controllo rispondono 403 agli strumenti automatici: prefissi a uso
  interno (2, 02, 04), 977–979 e 98–99 vengono dalle GS1 General Specifications
  (<https://ref.gs1.org/standards/genspecs/>), da ricontrollare a mano quando si scrive il codice.

## 12. Domande per Bianca

Le tre decisioni sopra sono prese. Restano due cose piccole:

1. **Il contatto nello User-Agent.** Open Food Facts chiede un contatto (un indirizzo email) nello
   User-Agent. Non mettiamo il tuo senza che tu lo dica: va bene un alias, o l'indirizzo del sito
   (`https://bohfame.bia3ia.com`) finché non ne scegli uno?
2. **Il modulo «Tell us how you'll use it».** Open Food Facts invita, senza obbligo, a dire come si
   usa l'API. Vuoi compilarlo tu?

---

## Per chi scrive il codice

### A. Il numero (`packages/domain/src/barcode/gtin.ts`, nuovo, puro)

```ts
type BarcodeKind = "gtin" | "store_internal" | "not_food";
type ParsedCode =
  | { ok: true; gtin: string; kind: BarcodeKind; format: "ean13" | "ean8" | "upca" | "upce" | "gtin14" }
  | { ok: false; reason: "length" | "digits" | "check_digit" };

parseBarcode(raw: string): ParsedCode
```

- Toglie spazi e trattini; accetta solo cifre; lunghezze 8, 12, 13, 14. Otto cifre sono un EAN-8,
  tranne quando il lettore dice `upc_e`.
- Cifra di controllo GS1: modulo 10, pesi 3 e 1 alternati partendo dalla cifra a sinistra di quella
  di controllo.
- Forma unica (`gtin`): UPC-E → UPC-A; UPC-A (12) → `0` + 12 = 13 cifre; GTIN-14 che comincia con
  `0` → le 13 cifre dopo; EAN-8 resta 8, e un numero a 13 cifre che comincia con cinque zeri è un
  EAN-8 scritto lungo (si tengono le ultime 8). Un GTIN-14 che comincia con 1–8 indica un cartone
  di più confezioni: si accetta, ma di solito nessuno lo conosce. Le tabelle esistenti accettano già 8–14 cifre
  (`provider_product_mappings_gtin`); la PR che scrive il codice normalizza nel seed e controlla che
  non ci siano doppioni.
- `kind`: `store_internal` per i prefissi `2`, `02`, `04` (nella forma a 13 cifre `02…` e `04…` sono
  UPC a uso interno) e per gli EAN-8 che cominciano con `0` o `2`; `not_food` per `977`, `978`, `979`, `98`, `99`; altrimenti `gtin`.
- Test a tabella: codici validi, cifra sbagliata, UPC-A/EAN-13 uguali, UPC-E espanso, EAN-8 non
  confuso con un EAN-13 con zeri, prefissi.

### B. Il lettore nel browser (`apps/web/src/features/barcode/`, nuovo)

```text
BarcodeButton.tsx     pulsante «Scansiona» + campo a mano; importa lo scanner con lazy()
ScannerDialog.tsx     <video>, mirino, messaggi (chunk separato)
detector.ts           sceglie il lettore (chunk separato)
camera.ts             apre e chiude lo stream
```

**Scelta del lettore** (`detector.ts`):

```ts
const RETAIL = ["ean_13", "ean_8", "upc_a", "upc_e"] as const;

export async function makeDetector(): Promise<Detector> {
  const Native = (globalThis as { BarcodeDetector?: typeof BarcodeDetector }).BarcodeDetector;
  if (Native) {
    const supported = await Native.getSupportedFormats().catch(() => []);
    if (RETAIL.every((f) => supported.includes(f))) return new Native({ formats: [...RETAIL] });
  }
  const [{ BarcodeDetector: Ponyfill, prepareZXingModule }, { default: wasmUrl }] = await Promise.all([
    import("barcode-detector/ponyfill"),
    import("zxing-wasm/reader/zxing_reader.wasm?url"),
  ]);
  await prepareZXingModule({ overrides: { locateFile: (p, prefix) => (p.endsWith(".wasm") ? wasmUrl : prefix + p) }, fireImmediately: true });
  return new Ponyfill({ formats: [...RETAIL] });
}
```

- Si usa `barcode-detector/ponyfill`, **non** `/polyfill`: non tocca `globalThis` e non sostituisce
  un lettore nativo parziale.
- La presenza di `BarcodeDetector` non basta (Chrome: «The presence of an interface doesn't tell you
  whether the underlying platform supports the feature»): conta `getSupportedFormats()`.
- `zxing-wasm` diventa una dipendenza diretta di `apps/web`, alla **stessa versione** che usa
  `barcode-detector` (oggi 3.1.9): un test confronta `ZXING_WASM_VERSION` con la versione installata,
  così un aggiornamento di una sola delle due non carica un `.wasm` sbagliato.
- `?url` fa sì che Vite copi il `.wasm` in `/assets/` con l'impronta nel nome: si serve dal nostro
  dominio con `Cache-Control: immutable` (`apps/api/src/web.ts`). Versioni fissate in
  `package.json` (regola di `docs/decisions.md`, «Versioni bloccate»).
- **Da verificare**: che nginx su Drago Nero comprima `application/wasm` (il gzip di nginx di default
  comprime solo `text/html`). Se no, si comprime alla build e il server manda il file già compresso,
  oppure si chiede alla proprietaria di aggiungere il tipo. Senza compressione il file viaggia a
  ~959 kB.

**Fotocamera** (`camera.ts`):

```ts
navigator.mediaDevices.getUserMedia({
  audio: false,
  video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
});
```

- `<video playsinline muted autoplay>`: senza `playsinline` iOS apre il video a tutto schermo.
- Senza `navigator.mediaDevices` (contesto non sicuro, per esempio `http://` in LAN) si mostra solo
  il campo a mano.
- Errori: `NotAllowedError` → permesso negato; `NotFoundError`/`OverconstrainedError` → nessuna
  fotocamera; altro → messaggio generico. Tutti mostrano il campo a mano.
- Si fermano **tutte** le tracce (`track.stop()`) dopo la lettura, alla chiusura, allo smontaggio
  del componente e su `visibilitychange` → `hidden`.
- Torcia solo se la traccia la dichiara (`getCapabilities().torch`), quindi in pratica su Android.

**Lettura**:

- Un ciclo con `requestVideoFrameCallback` dove c'è, altrimenti `setTimeout`, **al più 5 letture al
  secondo**; mai due `detect()` insieme.
- `detector.detect(video)` funziona con tutti e due i lettori. Se il thread principale soffre sui
  telefoni lenti, il ponyfill gira anche in un Web Worker (MDN: «available in Web Workers»), con
  `createImageBitmap(video)`; si misura prima di farlo.
- Un codice vale quando la **stessa** lettura arriva **due volte di fila** e `parseBarcode` lo
  accetta. Poi `navigator.vibrate?.(50)` (iOS non vibra) e la fotocamera si spegne.
- Nessun frame esce dal componente: niente `canvas.toBlob`, niente upload, niente salvataggio.

**Sicurezza del sito** (`apps/api/src/app.ts`, `secureHeaders`):

- `scriptSrc: ["'self'", "'wasm-unsafe-eval'"]`. Con `script-src 'self'` il WebAssembly è bloccato;
  `'wasm-unsafe-eval'` permette solo di compilarlo, non `eval` di JavaScript. Supporto: Safari e iOS
  16+, Chrome 97+, Firefox 102+; più vecchi di così non c'è comunque il resto.
- `connectSrc` resta `'self'`: il `.wasm` viene dal nostro dominio.
- `Permissions-Policy: camera=(self)`, così nessun iframe può chiedere la fotocamera.

**Interfaccia**: segue `docs/design.md` (niente schermata scura generica con un quadrato verde:
mirino nostro, testi in italiano, `prefers-reduced-motion` rispettato). Screenshot telefono e desktop,
chiaro e scuro, come per ogni modifica grafica.

### C. Schema (migrazioni solo additive)

Il numero della migrazione si decide dopo la coda delle `0009` (catalogo, §10, passo 0).

| Cambio | Perché |
|---|---|
| Riga `open-food-facts` nel registro delle fonti (`price_providers`, `seed/registry.ts`), `capabilities: ["products"]`, stato `evaluating` finché la voce di `docs/sources.md` non c'è | i prodotti di Open Food Facts sono righe di quella fonte, separate dalle altre, come per Open Prices. La fonte non dà mai osservazioni di prezzo |
| `products`: indice su `gtin`; indice unico parziale (`provider_id`, `external_id`) c'è già; indice unico (`owner_principal_id`, `gtin`) dove `scope = 'private'` | ricerca per codice; un solo prodotto privato per persona e codice |
| Nuova `barcode_lookups` (`provider_id`, `gtin`, `outcome` `found`/`not_found`, `checked_at`, `source_modified_at`), unica su (`provider_id`, `gtin`), **senza principal** | la cache del §3.5, compreso «non lo hanno» |
| `product_matches`: nessuna colonna nuova. La scelta personale è una riga `private` `approved`; una scelta nuova porta la vecchia a `rejected` nella stessa transazione | «conferma una volta, poi si ricorda» |
| Nuova `off_category_ingredients` (categoria → `ingredient_id`), scritta dal seed da un file rivisto | il passo 3 del §4 |
| `shopping_items.purchased_product_id` (nullable, `on delete set null`) | il prodotto preso davvero (spec §15.2) |

I prodotti di Open Food Facts nei `products`: `provider_id` = la fonte, `external_id` = `gtin` = il
codice, `scope = 'public'`, nome e marca come arrivano, `package_label` = `quantity`,
`net_quantity`/`net_unit` da `product_quantity`/`product_quantity_unit` solo se l'unità è g, kg, ml,
cl, l; `attributes` con `categories_tags`, `allergens_tags`, `traces_tags`, `last_modified_t`,
`lang`. `usable_quantity` è obbligatoria e positiva: senza una quantità leggibile **non si crea la
riga** e il prodotto si mostra solo come proposta (il lotto nasce «presente, quantità ignota»).

### D. Contratto dell'API (`packages/contracts/src/barcodes.ts`, nuovo)

Tutte le rotte vogliono un account (`requireAccount`, come dispense e liste). La ricerca è un `POST`:
il corpo non finisce nei log delle richieste, il percorso sì (`app.ts`).

```ts
// POST /barcode-lookups  — legge soltanto; idempotente
export const BarcodeLookupRequest = z.object({
  code: z.string().trim().min(6).max(20),
  salesContextId: Id.optional(), // per i prezzi del §7
});

export const BarcodeLookup = z.object({
  code: z.string(),                       // forma unica
  kind: z.enum(["gtin", "store_internal", "not_food"]),
  outcome: z.enum(["found", "not_found", "invalid", "source_unavailable"]),
  product: z.object({
    id: Id.nullable(),                    // null: proposta da OFF non ancora salvata
    name: z.string(), brand: z.string().nullable(), packageLabel: z.string().nullable(),
    netQuantity: Quantity.nullable(), drainedQuantity: Quantity.nullable(),
    source: z.enum(["own", "catalog", "chain", "open_food_facts"]),
    providerKey: z.string().nullable(),
    attribution: PriceAttribution.nullable(), // per OFF: testo, licenza ODbL, link alla pagina del prodotto
    declaredAllergens: z.array(z.string()), // solo informazione
    fetchedAt: Timestamp.nullable(),
  }).nullable(),
  food: z.object({
    proposal: z.object({ ingredientId: Id, name: z.string(),
      reason: z.enum(["your_choice", "public_match", "category", "name"]) }).nullable(),
    needsConfirmation: z.boolean(),
    allergenWarning: z.object({ allergens: z.array(z.string()), ingredientName: z.string() }).nullable(),
    candidates: z.array(z.object({ ingredientId: Id, name: z.string() })).max(3),
  }),
  prices: z.array(PriceObservation),       // la forma già usata in pricing.ts, con fonte, data e offerta
});

// PUT /products/:id/my-food  { ingredientId }          → la scelta personale (§4)
// POST /products/manual  { code, name, brand?, quantity?, ingredientId } → prodotto privato (§5)
// POST /pantries/:id/lots  + productId facoltativo     → contratto esistente, un campo in più
// POST /shopping-lists/:id/scan-matches { productId, ingredientId } → righe candidate, non cambia niente
// PUT  /shopping-lists/:id/items/:itemId/check { checked: true, productId? } → spunta di oggi + prodotto preso
```

- `outcome: "source_unavailable"` arriva quando Open Food Facts non si può chiedere (limite, errore,
  pausa); il resto della risposta è quello che sappiamo da noi.
- Un `product.id` o un `ingredientId` altrui o malformato risponde 404 (AGENTS.md).
- Limite: 30 al minuto per principal, con il limitatore esistente (`security/rate-limit.ts`).

### E. Adapter Open Food Facts (`apps/api/src/providers/open-food-facts.ts`, nuovo)

- `GET https://world.openfoodfacts.org/api/v2/product/{code}.json?fields=code,product_name,product_name_it,generic_name,brands,quantity,product_quantity,product_quantity_unit,categories_tags,allergens_tags,traces_tags,last_modified_t,lang`
  - trovato: HTTP 200, `status: 1`, `status_verbose: "product found"`, i campi in `product`
    (lettura di prova del 18/12/2026: `product_quantity: 400`, `product_quantity_unit: "g"`,
    `product_name_it` presente anche se non è nell'elenco dei campi dell'export);
  - non trovato: HTTP 200, `status: 0` (`"no code or invalid code"`, senza `product`). La forma v3
    risponde 404: si usa la v2, che la documentazione dà come ancora supportata; il passaggio alla v3
    è una modifica dell'adapter e dei suoi test.
- Nome: `product_name_it`, poi `product_name`, poi `generic_name`; se mancano tutti, `found` senza
  nome vale come `not_found` (si chiede alla persona).
- Client: `SafeFetcher` (solo quell'host, niente redirect, risposta fino a 1 MB), **timeout 5 s** (c'è
  una persona che aspetta), User-Agent `BohFame/<versione> (<contatto>)` da configurazione
  (`OFF_CONTACT`, §12).
- Limite: un secchiello di 10 gettoni al minuto per processo, una richiesta alla volta; l'app è un
  solo processo (`docs/deploy.md`). Nessun nuovo tentativo dentro la richiesta della persona.
- `429`, `503`, timeout ripetuti: pausa di 10 minuti (`source_unavailable`), `last_failure_at` e
  `last_error` sul registro come fanno gli altri adapter. `401`/`403`: fonte `degraded`.
- Sviluppo: `OFF_BASE_URL=https://world.openfoodfacts.net` con le credenziali di prova pubbliche che
  dà la documentazione; produzione `https://world.openfoodfacts.org`. Interruttore
  `OFF_LOOKUP_ENABLED` (spento di default) oltre allo stato del registro.
- Log: esito, durata, stato HTTP. **Mai il codice** insieme alla sessione.

### F. Bozza della voce per `docs/sources.md`

La aggiunge la PR dell'adapter, con la sezione nuova «Prodotti»:

> ### open-food-facts — Open Food Facts (prodotti)
>
> - Stato: **evaluating**, ricerca spenta (`OFF_LOOKUP_ENABLED=false`). Capacità: `products`. Nessun
>   prezzo.
> - Evidenze (18/12/2026): API pubblica `world.openfoodfacts.org/api/v2/product/{code}`, lettura senza
>   account; limiti 15 letture di prodotto e 10 ricerche al minuto per IP; User-Agent
>   `NomeApp/Versione (contatto)` richiesto; server di prova `world.openfoodfacts.net`; «1 API call =
>   1 real scan by a user». Indirizzi in `docs/algoritmi/codice-a-barre.md` §11.
> - Licenza: ODbL (database), DbCL (contenuti), CC BY-SA (foto, che non usiamo). Attribuzione su ogni
>   prodotto con link alla sua pagina e in /fonti. Dati tenuti separati dalle altre fonti.
> - Come leggiamo: §3.4–3.5 e appendice E del documento di progetto.
> - Per accenderla: adapter con test verdi, contatto dello User-Agent scelto, prova a mano su 20 codici
>   di prodotti veri presi dalla dispensa della proprietaria (lanciata da lei: gli agenti non vedono
>   codici veri di nessuno), con quanti trovati, quanti con quantità leggibile, quanti con alimento
>   proposto giusto.

### G. Test, solo con codici sintetici

**Codici sintetici**: prefisso **952**, che GS1 riserva agli esempi (guida di stile, §2.18), con la
cifra di controllo giusta, per esempio `9520000000010` (generati da un helper nei test, non scritti a
mano). Per i codici di negozio: prefisso `2`. Nessun codice di un prodotto vero nei test, nelle
fixture o nel seed; le associazioni delle catene restano quelle già nei file rivisti.

| Dove | Cosa |
|---|---|
| `packages/domain` | `parseBarcode`: tabella di casi (§A). Proposta dell'alimento: ordine dei passi, categoria larga che non propone, avviso allergeni che toglie la proposta e non si ricorda, quantità ignota che resta ignota |
| `apps/api` (Postgres vero, `TEST_DATABASE_URL`) | ordine nostra tabella → catene → OFF; cache trovato/non trovato con orologio finto (30 e 7 giorni); copia vecchia usata quando OFF non risponde; secchiello a 10/min e pausa dopo 429/503; `store_internal` e `not_food` mai mandati fuori; prodotto privato visibile solo al proprietario, 404 per gli altri; scelta nuova che porta la vecchia a `rejected`; prezzi solo del contesto chiesto e avviso con confezione diversa; nessun log con il codice |
| fixture OFF | `apps/api/test/fixtures/open-food-facts/`: risposte scritte a mano con la forma vera (trovato con e senza quantità, non trovato, 429, 503, HTML al posto del JSON), codici 952…, nomi «Prodotto di prova». Nessun test chiama la rete |
| `apps/web` | lettore finto con la stessa interfaccia di `BarcodeDetector`: scelta nativo/ponyfill da `getSupportedFormats`; due letture uguali prima di accettare; fotocamera spenta su chiusura e su `visibilitychange`; campo a mano con cifra di controllo; messaggi per permesso negato e nessuna fotocamera |
| e2e (Playwright, Chromium della macchina) | il percorso a mano: dispensa → «Aggiungi con il codice» → numero 952… → scheda con attribuzione → conferma alimento → lotto. Poi la seconda volta: alimento già scelto. Lista: spunta con il codice. La fotocamera vera si prova con `--use-fake-device-for-media-stream` e un video sintetico del codice 952… generato nel test; se Chromium headless non ha il lettore nativo, il test passa dal ponyfill, che è proprio il percorso di iPhone |
| a mano, prima del rilascio | un iPhone e un Android veri: permesso, lettura, torcia, campo a mano; il peso scaricato nella scheda Rete |

### H. Ordine dei lavori

Ogni passo è una PR con i suoi test.

1. `parseBarcode` e i suoi test (dominio puro).
2. Schema del §C, registro con `open-food-facts` in `evaluating`, contratti del §D.
3. `POST /barcode-lookups` con i passi 1 e 2 (solo dati nostri e delle catene), prodotto manuale,
   scelta personale dell'alimento.
4. Adapter Open Food Facts con cache e limiti, spento; voce in `docs/sources.md`.
5. Lettore nel browser e campo a mano in dispensa (lotto con prodotto). CSP e Permissions-Policy.
6. Spunta con il codice in lista e prodotto preso davvero.
7. Tabella delle categorie (§4, passo 3), iniziata con le categorie degli alimenti più frequenti.
8. Prova a mano della proprietaria (§F) e accensione.

Il passo 4 del §4 (nome del prodotto attraverso l'abbinatore) arriva quando c'è l'abbinatore del
catalogo (catalogo, §10, passo 6); prima si propone solo con i passi 1–3.
