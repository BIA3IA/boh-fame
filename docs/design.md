# Design: regole e direzione

Questa pagina vale per ogni modifica all'interfaccia. Ha due parti: la direzione visiva di Boh, fame. e le regole per non scivolare nell'estetica generica da "sito fatto con l'AI" (AI slop). Le regole vengono dalle fonti in fondo, adattate a questo progetto. La specifica (§6.1, §6.2) resta l'autorità su accessibilità, token e font di sistema; le deviazioni sono in `docs/decisions.md`.

## Direzione: melanzana e zucca

Il viola e l'arancione li ha scelti la proprietaria. Li prendiamo dal cibo, non da un kit di interfaccia.

- **Melanzana** è il colore del marchio. Il viola tende al rosso (tinta intorno a 290°), non al blu-violetto dei kit (#6366f1, #8b5cf6, #b99af5): quello è il segno più riconoscibile delle interfacce generate. Si usa per link, selezione, icone delle scorciatoie e per i **blocchi melanzana** (`.brand-surface`).
- **Zucca** (`--accent-fill`) è riservato all'**unica azione principale** della schermata e ai dettagli sopra la melanzana: il segno della pagina corrente, la virgola del wordmark. Tre pulsanti arancioni pieni nella stessa vista sono un errore, con un'eccezione voluta dalla proprietaria: in home i cinque modi di partire («Troviamo qualcosa», «Ho solo questo», «Ho un budget», «Zero sbatti», «Ho voglia di…») sono un solo gruppo di pulsanti uguali: «Troviamo qualcosa» su tutta la riga, gli altri quattro due per riga sotto (su telefono senza freccia), zucca e melanzana alternate a scacchiera. Qui la melanzana piena fa da pulsante, come `Button` primario. Seconda eccezione: le card «Come la vuoi?» scelte diventano arancioni piene, come ha chiesto la proprietaria; possono essere più d'una, perché si combinano. Terza: in «Boh, importa ricette» il riquadro «Scrivila tu» ha il bordo zucca (`--accent-fill`, 2 px), come ha chiesto la proprietaria (issue #31): è un bordo, non un pulsante pieno, e il suo «Nuova ricetta» resta a contorno.
- I fondi sono neutri con una punta di melanzana; il testo è crema, non grigio puro.
- **Titoli:** Bricolage Grotesque (OFL, incluso nel bundle con `@fontsource-variable`, nessun servizio esterno). **Testo corrente:** stack di sistema, come chiede la specifica. Niente terzo font.
- **Icone:** solo Lucide, tramite `components/ui/Icon.tsx`, a tratto fisso. Mai emoji come icone o come elenchi puntati. Niente frecce Unicode (← →) nei pulsanti e nei link: il font le disegna a parte e la proprietaria le trova brutte (18/12/2026); basta la parola («Avanti», «Tutte le ricette»). Vanno bene le spunte ✓ e la freccia dentro una frase che descrive un cambio («200 g → 300 g»).

## Impaginazione

Su uno schermo largo le cose stanno al centro e in ordine, non ammucchiate a sinistra. Valgono per ogni pagina:

- **Due larghezze, nei token.** `--page-wide` (1200 px) per le griglie e le pagine a due colonne; `--page-reading` (720 px; il corpo del testo lì dentro si ferma a 68 caratteri, vedi sotto) per le pagine fatte di testo, di una sola lista o di un pannello di accesso: Privacy, Fonti, Negozio e prezzi, Impostazioni, 404, e le pagine per chi ha un account viste da un ospite. La colonna di lettura sta al centro con il suo titolo dentro (`Reading` in `components/ui/Page.tsx`): mai un blocco stretto attaccato a sinistra con mezza pagina vuota a destra.
- **Barra in alto a sezioni.** Il logo porta alla home. Accanto ci sono tre sezioni. Una sezione con più pagine le mostra in una tendina, con una riga che spiega a cosa serve ciascuna: **Cucina** (Boh scegli tu, tutte le ricette, preferiti, storico, importa) e **Spesa** (dispensa, lista, negozio e prezzi). Una sezione con una pagina sola è un link diretto, senza tendina: **Gruppi** porta a `/gruppi`, dove voto e ruota sono due modi della stessa pagina. Le voci e i titoli delle pagine cominciano con «Boh,» («Boh, tutte le ricette»). A destra c'è solo l'omino: accesso o chi sei, impostazioni, fonti, privacy. Sul telefono le stesse sezioni stanno in un unico pannello «Menu», mentre la barra in basso resta per le quattro mete più usate. Le tendine sono pulsanti che aprono link normali (schema *disclosure*, non un menu ARIA), una aperta alla volta; Esc le chiude e riporta il fuoco sul pulsante.
- **Gli stessi bordi per tutti.** Barra in alto, contenuto largo e piè di pagina partono e finiscono negli stessi punti: il logo, il titolo di una pagina larga e il filetto del piè di pagina stanno sulla stessa linea (nelle pagine di lettura il titolo sta nella colonna centrata). Sui telefoni con il notch il margine è il più grande tra `--page-gutter` e la zona sicura, in barra, pagina e piè di pagina. Il margine laterale (`--page-gutter`) cresce con lo schermo: 16, 24, 32 px.
- **Le griglie riempiono la riga.** Pochi elementi si allargano (`auto-fit`, come i tempi della ricetta); tanti elementi vanno in colonne con una larghezza minima (i prodotti di un negozio in due colonne). Niente tracce vuote a destra e niente prezzo a un metro dal suo nome.
- **Righe di testo da 60–75 caratteri.** Nella colonna di lettura paragrafi ed elementi di elenco si fermano a 68 caratteri (`.reading p, .reading li`): 720 px ne terrebbero circa 100. Nelle pagine larghe il testo va in colonne, non su tutta la larghezza.
- **Colonne che finiscono insieme.** Su desktop quello che allungherebbe una colonna molto più dell'altra va in una riga intera sotto entrambe (il costo nella pagina ricetta). L'ordine del DOM è quello che si vede, su ogni schermo: la tastiera e i lettori di schermo non saltano su e giù.
- **Ritmo verticale.** Un titolo di sezione ha più spazio sopra (32 px) che sotto (12 px), così si vede dove comincia una parte nuova. Oggi lo fa la classe `.prose` (Privacy); le altre pagine lo prendono quando vengono riviste.

Controllo: screenshot a 1280, 1440, 1920 e 2560 px oltre a quelli della regola 21.

## Regole

### Colore
1. Niente sfumature decorative: niente testo sfumato, niente sfondi radiali sulle schede, niente pulsanti in gradiente. Le eccezioni sono funzionali (lo shimmer dei caricamenti, la sfumatura di uno scroll orizzontale) più una voluta dalla proprietaria: «Troviamo qualcosa» in home va dalla zucca al lilla (`--lilac-fill`), col testo scuro che si legge su tutti e due i capi.
2. Niente aloni (`box-shadow` colorati, "glow") e niente vetro smerigliato (`backdrop-filter`).
3. Ogni colore ha un ruolo: zucca = agisci, melanzana = marchio e selezione, verde/giallo/rosso = stato. Un colore di stato non si usa per decorare.
4. Le coppie di contrasto stanno in `styles/contrast.test.ts`. Un token nuovo che porta testo va aggiunto lì.

### Composizione
5. Niente muro di schede uguali. Le voci di navigazione sono **righe di una lista** con filetti sottili. Una scheda si usa solo quando contiene un'interazione (un modulo, una proposta da scegliere).
6. Prova della scheda: se togli bordo, fondo e raggio e si capisce lo stesso, la scheda non serve.
7. Una sola azione principale per vista. Le secondarie sono a contorno o link. In home la scelta di come partire conta come un'azione sola, divisa in cinque pulsanti uguali (vedi Zucca, sopra).
8. Le composizioni asimmetriche (7/5 su desktop) sono meglio dei blocchi centrati impilati. Su desktop nessuna colonna resta vuota per metà pagina.
9. Le spaziature vengono dalla scala dei token (4, 8, 12, 16, 24, 32, 48, 64). Nessun valore inventato.

### Forma
10. Il raggio dipende dal ruolo, e solo dai token: `--radius-inner` (6 px) per ciò che sta dentro un controllo (un segmento, un giorno del calendario), `--radius-control` (10 px) per pulsanti, campi, select e voci di menu, `--radius-m` (16 px) per schede, riquadri e menu a comparsa, `--radius-l` (20 px) per dialoghi e fogli, `--radius-pill` per chip e badge di stato. Nessun valore in pixel scritto a mano, a parte i cerchi (50%).
11. Nel tema scuro la profondità viene dai gradini di superficie (`--bg` → `--surface` → `--surface-raised`) e dai filetti, non dalle ombre. Ombre solo su ciò che galleggia (menu, dialoghi).
12. Niente controlli di sistema: select con `Select`, date con `DateField` (`components/ui/`), checkbox e radio già disegnati in `styles/base.css`. Un `<select>` o un `<input type="date">` nuovo è un errore.
13. Segnaposto delle ricette senza foto: una piastrella piatta con una sola icona di categoria (spec §6.1). Mai finte foto e mai "blob" astratti.

### Testo
14. Il testo dice cose concrete: "Tre idee che rispettano i tuoi vincoli", non "Scopri un mondo di sapori". Le frasi di riempimento si tagliano.
15. Gli stati vuoti, di caricamento e di errore sono scritti come parlerebbe una persona e dicono cosa fare dopo. Uno stato vuoto è un disegno con un titolo, due righe e l'azione, senza cornice tratteggiata intorno: quando l'azione è un modulo breve (creare la prima dispensa), il modulo sta lì dentro.
16. Maiuscolo solo per etichette brevi, con un po' di spaziatura tra le lettere. Titoli in maiuscola solo all'inizio della frase.
17. Numeri, prezzi e tempi in cifre tabulari (`.num`, `<data>`, `<time>`).

### Movimento
18. Il movimento segnala un cambio di stato: la ruota che gira, un menu che si apre, il vincitore che compare. Niente animazioni in loop per decorare (la vecchia ciotola "fumante" e il puntino pulsante del banner sono stati tolti). Unica eccezione, scelta dalla proprietaria: il logo. Nella padella saltano i pezzi e il «?» saltella, di continuo, un salto ogni 1,8 s (`LogoMark`, `motion="loop"`: barra in alto, caricamento, stati vuoti, pannello di accesso, 404). Sul sito il logo è solo il fumetto, senza il quadrato viola dietro: crema sul tema scuro, viola sul chiaro (`--logo-bubble`, `--logo-ink`). Il quadrato resta nelle icone dell'app e nella favicon, che devono avere uno sfondo loro. Il piccolo logo del piè di pagina sta fermo (`motion="still"`), così su una schermata se ne muovono al massimo due o tre. La home è l'eccezione voluta dalla proprietaria: lì si muovono il fumetto del titolo, le icone dei pulsanti per partire e quelle dei gruppi. Animazioni solo con le proprietà singole (`animation-duration`, `animation-delay`, …): una scorciatoia `animation:` senza nome diventa `animation: none` nella build di produzione. Lo stesso vale per i disegni delle ricette senza foto (`RecipeArt`): si muovono di continuo, un colpo ogni 2 s, sfasato per ogni ricetta così una griglia non si muove all'unisono. E le due icone dei gruppi nella fascia viola della home (`MovingIcons`): la ruota della fortuna gira, l'urna di «Decidiamo insieme» apre il coperchio e si disegna il segno di spunta. Le stesse due icone stanno nel modulo per creare una stanza e nella lista delle stanze in `/gruppi` (`ModeIcon`), così la ruota è una sola in tutto il sito; nella lista stanno ferme (`still`), altrimenti si muoverebbe una riga per stanza. Stesso tratto e griglia delle icone Lucide, così non sembrano un'altra famiglia. Infine i disegni degli stati vuoti (`EmptyArt`, scelti dalla proprietaria al posto del logo): barattoli della dispensa che alzano il coperchio, una lista che si spunta, un cuore che batte, una pentola che sbuffa, una lente che si guarda intorno, un cartellino del prezzo che dondola, un dado che rotola. Sono SVG col tratto delle icone e i colori del tema, non immagini: restano nitidi e cambiano tema da soli. Uno per pagina vuota, mai in una pagina piena. E le icone dei cinque pulsanti per partire in home (`MovingSparkles`, `MovingCarrot`, `MovingWallet`, `MovingTimer`, `MovingSoup`): sono i disegni di Lucide con la parte che racconta qualcosa in movimento (la stella che respira, le foglie della carota, la moneta che cade nel portafoglio, la lancetta, il vapore). In home il fumetto del logo, grande, fa da punto di domanda del titolo «Cosa mangiamo». E le icone delle card «Come la vuoi?» (`PresetCards`) in «Boh, scegli tu» e in «Boh, tutte le ricette», una per card come i pulsanti per partire in home. Altri loop no.
19. Durate: 120 ms per le azioni di routine (`--dur-fast`), 200 ms per le transizioni (`--dur`). Si animano solo `transform` e `opacity`. Ogni movimento rispetta `prefers-reduced-motion`. Due eccezioni volute: l'anello dell'orologio della modalità cucina (`StepClock`), chiesto dalla proprietaria, si svuota animando `stroke-dashoffset` in 1 s lineare, un passo per secondo come i numeri; con il movimento ridotto l'anello sparisce e restano i numeri. E il cuore dei preferiti sulla pagina ricetta cambia colore di bordo, sfondo e icona in 120 ms, come i colori di hover dei pulsanti.
20. Ogni controllo ha gli stati di riposo, hover, focus visibile, premuto e disabilitato. Un pulsante pieno disabilitato diventa neutro, non una versione sbiadita del suo colore.

### Controllo prima di consegnare
21. Screenshot di telefono (390 px) e desktop (1440 px), in tema scuro e chiaro, delle pagine toccate. Guardali davvero prima del commit.
22. Se nella stessa schermata compaiono tre di questi segni, la schermata va rifatta: viola-blu, sfumature, aloni, emoji come icone, schede tutte uguali, tutto centrato, lo stesso raggio ovunque, animazioni in loop (il logo a parte, regola 18).
23. Ogni scelta deve avere una ragione legata a questo prodotto ("la melanzana perché è un ortaggio"), non "perché sta bene".

## Fonti

- Anthropic, [Improving frontend design through Skills](https://claude.com/blog/improving-frontend-design-through-skills): font da evitare come display, palette con un colore dominante e un accento netto, critica delle sfumature viola.
- Refero, [anti-ai-slop.md](https://raw.githubusercontent.com/referodesign/refero_skill/f78b4eccf112d7a179b92afeafdd7e8684560ac2/references/anti-ai-slop.md): niente indaco o violetto di default, prova della scheda, niente emoji come icone.
- Kosta Canatselis, [Spot the slop](https://world.hey.com/kostac/spot-the-slop-a-ui-designer-s-guide-to-fixing-ai-defaults-4c448c9c): colori con un ruolo, movimento solo con uno scopo, testo concreto, guardare prima di consegnare.
- [Anti AI slop ban list](https://github.com/Laith0003/ux-skill/wiki/Anti-AI-slop-ban-list): niente tre schede uguali, raggio per ruolo, ombre leggere, durate e curve.
- Wathan e Schoger, Refactoring UI ([riassunto](https://cdn.jsdelivr.net/npm/claude-code-skills@0.5.0/data/skills/ux-ui-design-system/references/refactoring-ui.md)): gerarchia con peso e colore prima della dimensione, scale fisse, grigi con una tinta.
