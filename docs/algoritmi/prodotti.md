# Dal nome di un prodotto all'alimento

Chi carica negozi e prezzi (`docs/ingest.md`) può dire di ogni prodotto che alimento è, con
`ingredientKey`. Farlo a mano per migliaia di prodotti è il lavoro vero, e senza quell'abbinamento
nessun costo di ricetta usa il prezzo. Qui è deciso quando lo facciamo noi, dal nome.

**Una regola sopra tutte**: meglio un abbinamento in meno che uno sbagliato. Un prezzo che nessuno usa
si nota (torna in `unmatched`); un costo sbagliato no.

Codice: `packages/domain/src/matching/product-matcher.ts` (le regole), `product-brands.ts` lì accanto (le marche),
`packages/db/src/products/auto-match.ts` (chi decide, la rilettura, la coda).

## 1. Perché non basta l'abbinatore delle ricette

In una riga di ricetta le parole in più sono quasi sempre innocue: «burro freddo a cubetti» è burro.
Sullo scaffale sono quasi sempre un altro prodotto: «Biscotti al burro», «Latte di cocco», «Sugo al
basilico», «Pasta ripiena agli spinaci», «Shampoo al miele». E la stessa parola cambia senso:
«Melanzane 280 g» è un vasetto, «Banana 200 g» uno snack, «Funghi porcini 30 g» sono secchi e costano
dieci volte i freschi. Per questo l'abbinatore di `alimenti.md` §6 serve solo per **proporre**, mai per
abbinare un prodotto.

## 2. Quando è sicuro

Un prodotto si abbina da solo solo se **tutto** il suo nome è il nome di **un** alimento, tolte tre cose:

1. la marca, mandata in `brand` o scritta all'inizio o alla fine del nome. Quella in `brand` si toglie se la
   conosciamo o se è un nome proprio (mai se contiene una parola come «yogurt» o il nome di un alimento:
   «Frutta Viva Yogurt» resta); quella nel nome, solo se la conosciamo;
2. pesi e formati («500 g», «6 x 1,5 l», «conf. da 4»);
3. una lista chiusa di parole che non cambiano cosa si compra: bio, DOP, IGP, italiano, UHT, sottovuoto…
   Alcune valgono solo per certi alimenti: «da allevamento a terra» per le uova, «trafilata al bronzo» per
   la pasta, «24 mesi» per parmigiano e grana, «omogeneizzato» per il latte, «surgelato» per verdura, carne e pesce.

Qualunque altra parola che resta («al limone», «per lavastoviglie», una marca che non conosciamo scritta nel
nome) rende il prodotto dubbio.

Il nome deve poi essere uno di questi: il nome o il plurale del catalogo; un sinonimo che dice tutto quello
che dice il nome («petti di pollo»); un nome della lista rivista a mano `PRODUCT_NAMES` («semola
rimacinata», le forme della pasta); un nome più una varietà dichiarata nel catalogo («mele golden»). Gli
altri sinonimi, nati per le ricette, propongono soltanto.

Anche con il nome giusto il prodotto resta dubbio se c'è un'obiezione:

| `why` | Significa | Esempio |
| --- | --- | --- |
| `extra_words` | Il nome comincia con quell'alimento e dice altro | «Farina 00 per pizza», «Spaghetti senza glutine» |
| `generic_name` | Per una ricetta basta, su uno scaffale può essere altro | «Acqua», «Cioccolato», «Coppa», «Latte in polvere» (anche per neonati) |
| `several_foods` | Il nome è di più alimenti | «Panna 200 ml»: fresca o da cucina |
| `form_unknown` | Fresco, secco, in scatola o con il guscio: non si capisce | «Melanzane 280 g», «Fagioli neri 400 g», «Noci 500 g» |
| `unit` | La confezione è misurata in un modo in cui quell'alimento non si vende | «Latte intero 500 g» |
| `pack_size` | Quell'alimento non si vende in confezioni così | «Petto di tacchino 120 g» (affettato), «Curry 150 g» (patatine), «Uovo 1 pz» (cioccolato), «Rum 10 ml» (aroma) |
| `brand_unknown` | La marca non è fra quelle ammesse per quell'alimento (§2.1) | «Mozzarella» di una marca vegetale, «Limone» di una marca di tisane |
| `brand_missing` | Tutto va bene, ma chi carica non ha detto la marca (§2.1) | «Mozzarella 125 g» senza `brand` |
| `allergens` | Il nome, senza la marca, nomina un allergene che l'alimento non ha, o ne esclude uno: una rete di sicurezza, di solito basta `extra_words` | |
| `similar_name` | Solo un nome simile | |
| `same_name` | Il nome sarebbe sicuro, ma è arrivata una chiave che non conosciamo (§3) | |

L'alimento proposto è quello con cui il nome **comincia**, mai uno che viene dopo: «Biscotti al burro»
propone i biscotti, non il burro. Al massimo tre proposte. Quello che non si mangia (detersivi, cosmetici,
cibo per animali riconoscibile) non propone niente.

Il catalogo che si legge è solo quello **pubblico**. L'unità decide se il nome è sicuro, non come si calcola
un costo: pezzi contro grammi resta alle regole dei costi, e quello che non si sa resta `null`.

### 2.1 La marca: un elenco di quelle ammesse

La stessa parola su una marca diversa è un altro prodotto: «Mozzarella» può essere vegetale, «Limone» una
tisana, «Pesca» un tè, «Uovo» cioccolato. Vietare quelle marche una per una non finisce mai, quindi l'elenco è
di quelle **ammesse** (`product-brands.ts`). Un nome sicuro si abbina solo se:

- chi carica dice che il negozio non ne mostra nessuna (`brand: null`); oppure
- è il marchio normale di un'insegna (Esselunga, Coop, Conad, Carrefour, Lidl…), che vale per ogni alimento. Le
  loro linee vegetali, «senza» e per bambini hanno un altro nome e non ci sono; oppure
- è un produttore elencato **per quel tipo di alimento**: Barilla per pasta e farina, Mutti per il pomodoro,
  Lindt per il cioccolato e mai per la frutta.

Le marche di Lidl ed Eurospin (Milbona, Italiamo, Tre Mulini, Delizie dal Sole, Dolciando…) stanno fra i produttori: ognuna
copre solo alcuni alimenti. Fuori apposta «Amo Essere Veg», «Amo Essere Senza Lattosio» e «Amo Essere Senza Glutine».

Tutto il resto è `brand_unknown`: non si abbina, l'alimento va in revisione come prima proposta e una persona
lo conferma una volta. Se il prodotto porta due marche (una in `brand`, una nel nome) devono andare bene tutte e due.

**Aggiungere una marca**: solo se *tutto* quello che vende con il nome semplice di quell'alimento è
quell'alimento. Mai una marca vegetale, «senza» o per bambini, né una che ha una linea così con lo stesso nome.
Poi si alza `PRODUCT_MATCHER_VERSION`.

**«Nessuna marca» e «non lo so» sono due cose diverse.** Se `brand` manca, o è un testo vuoto, il prodotto non si
abbina mai da solo: è `brand_missing`, con le stesse proposte. Un testo messo al posto della marca («Senza
marca», «Generico», «N/D», «-») è una marca che non conosciamo, quindi `brand_unknown`: non sappiamo cosa copre.
La differenza resta sul prodotto, nella colonna `no_brand`, così la rilettura notturna decide come il carico.
Con `brand` a `null` e `no_brand` falso la marca manca: vale anche per tutti i prodotti caricati prima della colonna.

### 2.2 La confezione

- **Frutta e verdura** si abbinano solo con un segno che sono fresche: a peso variabile, una parola («fresche»,
  «surgelati», «in rete», «sfuse»), un chilo o più, oppure pochi pezzi (al massimo 12, e al plurale: «Limoni 4 pz»
  sì, «Limone 20 pz» sono bustine). Insalate, broccoli e verze bastano a sé da 50 g in su. Conta la quantità,
  non come è scritta: 0,82 kg vale 820 g. Pomodori, asparagi, erbe, pesce e altri che si vendono anche in
  barattolo o secchi vogliono la parola o il peso variabile anche sopra il chilo.
- **«Vaschetta»** non dice che è fresco: anche il gelato è in vaschetta. Si ignora solo per latticini, carne e
  pesce, e mai come prima parola.
- **Pesi plausibili** (`PACKS`): spezie fino a 80 g, carne cruda da 200 g, uova da 4 a 30 (sullo scaffale delle uova va bene ogni numero), riso e cereali da
  300 g, pasta da 250 g… Una quantità che non si sa non passa.
- **A peso variabile** non c'è una confezione da giudicare, ma il banco dei salumi usa gli stessi nomi: «Petto di
  tacchino 0,1 kg» è affettato. Carne cruda, salmone e trota vogliono almeno 200 g; roastbeef e petto di tacchino
  400 g, perché di affettato se ne prendono 200-300 g. Frutta e verdura almeno 50 g: «Zucca 0,02 kg» sono semi.
- **Liquori e vini liquorosi** da 200 ml in su: sotto sono aromi per dolci.
- **Bevande e brodo a peso** non sono mai sicuri: sono latte in polvere, dadi, dolci al rum.

### 2.3 Lo scaffale: la categoria del negozio

Un catalogo d'insegna dice anche **dove** sta il prodotto («Dispensa > Legumi in scatola»). Chi carica può mandarlo
in `category`, e allora decide lo scaffale (`product-shelves.ts`): ognuno ha l'elenco chiuso degli alimenti che può
essere. Così «Fagioli borlotti 400 g» sono cotti in scatola e secchi fra i legumi secchi, e una mozzarella di un
caseificio che non conosciamo si abbina, perché gli scaffali vegetali e «senza» sono altri e non danno niente.

- Un nome fuori dall'elenco dello scaffale non si abbina: sullo scaffale dei biscotti non c'è burro.
- La marca non conta (§2.1 vale solo senza scaffale), tranne poche che vendono solo sostituti con lo stesso nome
  (`STAND_IN_BRANDS`): quelle non si abbinano mai.
- Quasi ovunque le parole che restano sono luoghi, tagli o linee del produttore («open») e non creano dubbi. Dove
  invece possono essere un gusto (yogurt, minestroni, sughi…) una parola sconosciuta è ancora un dubbio.
- Se più nomi stanno nel prodotto vince il più lungo: «Filetto intero di pollo» è petto, non un pollo intero.
- Dove si vende una cosa sola (`rest`: vini per colore, birra, grappa, acqua frizzante, caffè macinato) il prodotto è
  quella anche se il nome non lo dice: «Barbera d'Asti» fra i rossi. Serve un nome con almeno una lettera, e
  le parole di `not` lo fermano lo stesso («Chiaretto», «decaffeinato»). Gli allergeni letti nel nome qui non contano:
  «Cannonau di Sardegna» non è pesce.
- Fra le bevande vegetali (`plant`) valgono anche le marche di soli sostituti: lì la loro avena è avena.
- **Lo scaffale delle uova accetta anche poche uova** («2 Uova»): senza scaffale così poche sono di cioccolato.
- **Hamburger** vuol dire di bovino. Un'altra carne o un pesce comune nel nome non si abbina; ogni altra parola che
  non dice bovino, razza o formato («di lenticchie», «di bufalo», «manzo e bacon») lascia un dubbio. La confezione si giudica intera, perché «10 x 100 g» è normale.
- Le parole che cambiano la cosa (`CHANGES_FOOD`: «ripieno», «lessato», «gratinato») e quelle proprie di uno
  scaffale (`not`) fermano sempre l'abbinamento.
- Una categoria che non è in elenco è come nessuna: decide il nome, con le regole di prima.

- **Il maiale salato** (pancetta, guanciale, prosciutto…) di un altro animale o vegetale non si abbina: «bacon di
  tacchino» non è pancetta.
- **Nomi che fanno anche da ripieno o da pubblicità** (`CLOSED_NAMES`: «bacon», «filetti di pollo», «salmone affumicato»):
  una parola in più che non conosciamo lascia un dubbio, anche dove di solito basta il nome («Bacon di funghi», «Wrap
  salmone affumicato»).
- **«Patate per forno», «cipolle in rete», «peperoni tricolore»**: il consiglio d'uso e la confezione non cambiano
  l'alimento. «Patatine speziate» e «crocchette» sì, e restano fuori.
- Un discount mette insieme cose che altri separano («Olio e aceto», «Dadi e brodi», «Pane e panini»): lo scaffale ha
  gli alimenti di tutti e due, ognuno con i suoi nomi.
- **Il dado non è brodo**: può portare glutine o soia, quindi non sostituisce il brodo vegetale.

La categoria resta in `products.attributes.category`, così la rilettura notturna decide come il carico. Non si mostra.

Su circa 29.000 prodotti letti in otto listini, tutti gli scaffali insieme (regole 6): da 4.999 a 8.031 abbinati, da
2.458 a 686 in dubbio. Gli altri non hanno un alimento nel catalogo o sono piatti pronti e dolci. I nuovi sono stati
riletti da chi ha scritto le regole, poi da una seconda revisione che ha trovato altri errori, corretti: qualcuno può
restare.

**Aggiungere uno scaffale**: guardare tutti i prodotti che ci stanno, non solo quelli giusti; poi si alza
`PRODUCT_MATCHER_VERSION`.

## 3. Chi decide, e dove è scritto

L'abbinamento è la riga pubblica di `product_matches`, come prima. Chi l'ha fatto sta in
`products.attributes.match`:

- `by`: `auto` (dal nome), `caller` (la chiave di chi carica), `person` (la proprietaria);
- `outcome`: `linked`, `doubt` (non abbinato, con proposte), `none` (non abbinato, niente da proporre o rifiutato).

L'alimento lì dentro non c'è: unire due alimenti (`alimenti.md` §3.6) sposta le righe di `product_matches`,
non un JSON. Un abbinamento senza `match` è di prima di questo passo: lo ha fatto la chiave di chi carica.

| Arriva | Cosa succede |
| --- | --- |
| Una chiave che conosciamo | Vince sempre, anche su una scelta della persona |
| Nessuna chiave, e c'è una scelta di chi carica o di una persona (anche «Nessuno di questi») | Resta |
| Nessuna chiave, negli altri casi | Decide il nome: sicuro, si abbina; non sicuro, si toglie anche un abbinamento automatico di prima |
| Una chiave che non conosciamo | Torna in `unmatched` con le proposte. Non si abbina niente, neanche se il nome è sicuro: chi carica intendeva un alimento che non abbiamo. L'abbinamento che c'era resta |

La marca segue l'ultimo carico, come ogni campo facoltativo: un carico senza `brand` cancella quella di prima, e un
abbinamento fatto dal nome torna in dubbio. Quello di chi carica o di una persona resta.

Una scelta il cui alimento non è più nel catalogo non vale più, e torna a decidere il nome. Lo stesso blocco
mandato due volte dà la stessa risposta e non scrive niente di nuovo.

## 4. I dubbi

- **Chi carica** li riceve nella risposta: `unmatched` con `reason` e `candidates` (`key`, `name`, `why`).
  Rimanda il prodotto con la chiave giusta.
- **La proprietaria** li trova nella pagina operatore del catalogo, «Prodotti da abbinare», prima quelli
  venduti in più negozi: «Usa …», «Scegli un altro alimento», «Nessuno di questi». Ci sono solo i prodotti
  in `doubt`: quelli senza nessuna proposta (`none`) riempirebbero la lista di cose che il catalogo non ha.
  Le proposte si ricalcolano ogni volta, con il catalogo di oggi. La lista c'è anche con la fonte spenta,
  così si può sistemare prima di accenderla.

Un abbinamento automatico sbagliato si corregge in due modi: rimandando il prodotto con la chiave, oppure nella
stessa pagina. Sotto «Prodotti da abbinare» c'è una riga chiusa, «Abbinati dal nome», con tutti gli
abbinamenti fatti dal nome: si cerca per prodotto, marca o alimento, e ognuno ha «Scegli un altro alimento» e
«Nessuno di questi». Quella risposta è di una persona: né il nome né il giro notturno la cambiano più. La
pagina manda anche l'alimento che mostrava: se nel frattempo è cambiato, l'API risponde 409 e si ricarica.

## 5. Quando il catalogo cresce

Lo stesso job notturno delle righe delle ricette (`alimenti.md` §6.8), con lo stesso interruttore
`CATALOG_RELINK` (`off`, `count`, `apply`), rilegge anche i prodotti caricati. **Con `count`, il default,
conta soltanto**: i prodotti già salvati si abbinano con `apply`, con `ops relink --apply`, o quando chi
carica li rimanda.

Cambia solo quello che ha deciso il nome. A differenza delle ricette, un abbinamento automatico che oggi
porterebbe altrove **si sposta**, e uno che non è più sicuro **si toglie**: nessuno l'aveva scelto, e un
costo che manca è meglio di uno sbagliato. Non tocca le scelte di chi carica o di una persona, né i prodotti
arrivati con una chiave sconosciuta.

I prodotti caricati prima della colonna `no_brand` e senza marca contano come `brand_missing`: un loro abbinamento
fatto dal nome si toglie al primo giro con `apply`, finché chi carica non li rimanda con `brand`.

Va a pagine, una transazione per pagina. Un prodotto occupato da un carico in corso si salta e aspetta il giro
dopo. Gli abbinamenti cambiati restano in `audit_events` (`catalog.relink_products`), con la versione delle
regole; nei log ci sono solo i conteggi.

## 6. Il corpus

`packages/domain/src/matching/products.corpus.it.json`: 1426 nomi di prodotto in italiano, con marca e
confezione, e l'alimento giusto. 638 hanno un alimento nel catalogo che il nome basta a dire; gli altri sono
trappole o prodotti che il catalogo non ha. Sono **scritti a mano**, nessuno viene da un negozio. Il test
pretende **zero abbinamenti sbagliati** e scrive il recupero.

- Oggi: 570 abbinati, tutti giusti; recupero 570 su 638, **89,3%**.
- **Questo numero non è una misura**: i nomi sono serviti a scrivere le regole. Contano i blocchi mai visti, al
  primo giro:

| Blocco | Chi l'ha scritto | Abbinati | Sbagliati |
| --- | --- | --- | --- |
| Secondo | chi ha scritto le regole | 37 | 4 |
| Terzo | chi ha scritto le regole | circa 60 | 12 |
| Quarto, regole più strette | chi ha scritto le regole | 35 | 0 |
| Revisione, nomi scelti per ingannare | un revisore indipendente | 153 | **117** |
| Revisione, nomi alla cieca | un revisore indipendente | 162 | 1 |
| Quinto, dopo l'elenco delle marche (153 nomi) | chi ha scritto le regole | 54 | 0 |
| Seconda revisione, nomi alla cieca (238) | un revisore indipendente | 88 | 0 |
| Gli stessi 238, senza dire la marca | un revisore indipendente | 131 | **circa 21** |

- Nel quinto blocco 63 nomi si potevano abbinare: 54 abbinati, 9 rimasti in dubbio. Zero sbagliati su 54 è
  compatibile con un errore vero fino a circa il 6%, e chi l'ha scritto conosceva le regole: il quarto blocco
  aveva dato zero anche lui, prima che la revisione trovasse 117 errori. I nomi sbagliati della revisione sono ora
  nel corpus come trappole.
- Su un catalogo vero **la precisione non è misurata**. Al primo carico vero e **prima di accendere la fonte**
  si guarda a mano un campione di `autoMatched`. Ogni errore diventa una riga del corpus e una regola.
- Primo carico vero (Eurospin, guardato il 23/12/2026 su un campione di 1318 prodotti presi cercando i nomi degli
  ingredienti delle ricette, quindi non a caso): le regole 3 ne abbinavano 35, tutti giusti, ma coprivano 101 righe di ricetta su 1356.
  Mancavano soprattutto le marche dell'insegna. Con le regole 4 sono 162, letti uno per uno senza trovare errori, e le
  righe coperte almeno 774. I nomi aggiunti vengono da questo campione: la prova vera sarà il prossimo carico.
- Restano fuori, nello stesso carico: frutta e verdura caricate prima della colonna `no_brand` (`brand_missing`) e le uova,
  salvate come «1 pz» anche quando il nome dice 4 o 6: abbinarle darebbe un prezzo per uovo sbagliato. Serve un nuovo carico.
- L'ultima riga è il motivo di `brand_missing`: senza la marca passavano prodotti vegetali, senza glutine, gelati e
  saponi. Oggi in quel caso non si abbina niente. Nella stessa revisione, fuori dal blocco, gli affettati a peso
  variabile si abbinavano alla carne cruda: ora sono nel corpus (§2.2).
- **Limite noto**: ci fidiamo di `brand: null`. «Mozzarella 125 g» vegetale mandata dicendo che il negozio non
  mostra marche si abbina alla mozzarella. Lo stesso vale per il cibo per animali. Chi carica deve mandare la marca
  vera e solo alimenti per persone (`docs/ingest.md`).
- Regole 5, con la categoria (guardate il 23/12/2026 su due cataloghi veri letti in locale): su 10015 prodotti di
  Esselunga gli abbinati passano da 357 a 1892, su 2770 di Eurospin da 303 a 653. I nuovi sono stati letti a occhio e
  gli sbagliati trovati sono diventati regole; una seconda persona non li ha controllati. Lidl manda una categoria
  sola per tutti gli alimentari, quindi lo scaffale non aiuta: 11 abbinati su 140, il resto va in revisione.
  I casi di prova sono in `product-shelves.test.ts`, con prodotti inventati.

Cambiando una regola o una marca si alza `PRODUCT_MATCHER_VERSION`.
