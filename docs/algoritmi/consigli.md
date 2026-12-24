# Il motore dei consigli

Progetto per l'issue #39, scritto prima del codice. Il codice delle pagine nuove (la home di #26,
il calendario di #29) userà il motore dopo l'ok di Bianca.

Le domande aperte sono state decise il 18/12/2026 su delega della proprietaria: sono nel §12 e si
possono ancora cambiare. `docs/decisions.md` («Il motore dei consigli») rimanda qui.

Il testo è pensato per essere letto da Bianca. Formule complete, nomi di file e ordine dei passi
nel codice stanno in fondo, nell'appendice «Per chi scrive il codice».

In breve:

1. **Un solo motore** decide cosa proporre in Sorprendimi, nella home («La ricetta di oggi» e le
   altre idee), nel riempimento della ruota, nel calendario e nelle stanze. Ogni pagina cambia
   solo il contesto (chi mangia, quando, quante proposte), mai la formula.
2. **Prima i filtri rigidi**, che non si superano mai: allergie e cibi che non mangi di chi è a
   tavola, «non rifarei», tempo, regole del pasto. Poi **un peso** per ogni ricetta rimasta, fatto
   di pochi fattori che si moltiplicano. Poi **un'estrazione** pesata, con un seme, a giri, con
   varietà.
3. **I gusti vengono prima del risparmio.** Il costo sposta solo le ricette quasi alla pari,
   tranne quando scegli «Risparmio».
4. **Nei gruppi conta chi è meno contento** («non dispiace a nessuno»), e un «non rifarei» di
   chiunque a tavola toglie la ricetta.
5. **Ogni proposta dice perché, in una frase**, presa dal fattore che l'ha spinta di più. Se
   niente l'ha spinta, nessuna frase.
6. **Ospiti: la stessa home per tutti, tutto il giorno. Con un account: personale.**
7. **Il codice di oggi converge senza cambiare comportamento**: prima si fotografano i risultati
   attuali, poi si sposta il codice, poi si cambia una cosa alla volta, ognuna con la sua PR.

## 1. Parole

| Parola | Cosa vuol dire qui |
| --- | --- |
| **Candidata** | Una ricetta che chi guarda può aprire e che è pronta. |
| **Filtro rigido** | Una regola che toglie una candidata e non si allenta mai, nemmeno per riempire la pagina. |
| **Peso** | Un numero per ogni candidata: 1 è neutro, 2 vuol dire «il doppio delle probabilità di uscire prima», 0,5 la metà. |
| **Fattore** | Un pezzo del peso: stagione, feste, gusti… I fattori si moltiplicano. |
| **Estrazione** | Il sorteggio pesato che mette in fila le candidate. |
| **Seme** | Il testo da cui parte il sorteggio: stesso seme e stessi dati, stessa fila. |
| **Giro** | In Sorprendimi, il passaggio su tutte le candidate: ognuna esce una volta, poi si ricomincia. |
| **Tavola** | Chi mangia: tu da solo, una coppia, una casa, una stanza. |
| **In coda** | Una ricetta che esce solo se le altre sicure non bastano a riempire la pagina. |

## 2. Da dove partiamo

Oggi ci sono già cinque modi di proporre, scritti in momenti diversi. Alcuni condividono pezzi,
altri no.

| Dove | Cosa fa oggi | Dov'è |
| --- | --- | --- |
| **Sorprendimi** | Filtri della ricerca, poi estrazione pesata a giri con i gusti (rifarei ×2,5, preferita ×1,8, così così ×0,6, appena cucinata ×0,15, stessa categoria di qualcosa cucinato oggi, ieri o l'altro ieri ×0,5, non rifarei mai). Una categoria per carta finché si può. Gli ospiti hanno l'estrazione uniforme. | `main`: `packages/domain/src/search/taste.ts`, `surprise.ts`, `apps/api/src/routes/search.ts` |
| **Altre idee** | Lo stesso filtro, poi l'ordine spiegabile della spec §13.4, che dipende dalla modalità (dispensa, budget, veloce), a giri. Con «evita le recenti» le ricette cucinate negli ultimi 14 giorni vanno in fondo. Nessun peso. | `main`: `rank.ts`, `nextRanked` |
| **La ricetta di oggi e le altre otto** | I pesi di Sorprendimi per chi ha un account, più feste (×3), picnic (×1,5) e stagione (×1,5 di stagione, ×0,35 chiaramente fuori). La prima con i pesi al quadrato. Seme: il giorno, più l'account. | PR #37 aperta: `recommend.ts` |
| **Riempi la ruota** | Il filtro unico delle allergie, fuori le ricette cucinate oggi, ieri o l'altro ieri, poi l'estrazione di Sorprendimi. Le «da controllare» solo dopo le sicure. | PR #46 aperta: `wheel-fill.ts`, `dietary/gate.ts` |
| **Suggerimenti delle stanze** | Solo per l'host. Vincoli della stanza (unione di tutti), poi un ordine fisso: compatibili, meno extra, meno spesa, meno tempo, titolo. Prime 24. Nessun gusto, nessuna stagione. | `main`: `apps/api/src/routes/rooms.ts` |
| **Calendario** | Non c'è ancora (#29). | — |

Dal 19/12/2026 (§11, passi 1 e 2) il codice di Sorprendimi, della home e della ruota è in
`packages/domain/src/recommend/`, diviso come nell'appendice A.1; i percorsi della tabella
rimandano lì con gli stessi nomi, e `loadCooked` è in `apps/api/src/recommend/load.ts`. Le
fotografie sono `recommend/golden.test.ts` e `apps/api/test/recommend-photo.test.ts`.

Dal 19/12/2026 «appena cucinata» va in coda ovunque (§11, passo 4, decisione 3;
`docs/decisions.md`, «Appena cucinata in coda»): quello che la tabella dice del ×0,15 e
dell'esclusione dalla ruota descrive il prima.

Dal 19/12/2026 solo le ricette pronte escono anche in Sorprendimi, in «Altre idee», nella ruota e
nelle stanze (§4, filtro 2; §11, passo 4; `docs/decisions.md`, «Solo ricette pronte, ovunque»):
l'ultimo dei quattro punti qui sotto descrive il prima.

Dal 19/12/2026 Sorprendimi, la home e la ruota usano anche il pasto (e, in Sorprendimi e nella
ruota, l'ora: §5.4, decisione 5;
`docs/decisions.md`, «Pasto e ora»): l'estrazione uniforme degli ospiti nella tabella descrive il
prima.

Dal 20/12/2026, con un account, Sorprendimi, la home e la ruota propongono almeno una ricetta mai
cucinata su tre, finché ce ne sono (§7, decisione 8; `docs/decisions.md`, «Quota di mai
provate»).

Dal 20/12/2026 i suggerimenti delle stanze passano dal motore, senza il limite di 200 ricette
(§6, §11 passo 4; `docs/decisions.md`, «Le stanze passano dal motore»): la riga «Suggerimenti
delle stanze» della tabella e il secondo dei quattro punti qui sotto descrivono il prima.

Quattro cose da sapere prima di unificare:

- **La home della PR #37 non passa ancora dal filtro delle allergie** della PR #46: sono due PR
  aperte nello stesso momento. Quando entrano tutte e due, la home deve passare dal filtro. È il
  primo passo del §11.
- **Le stanze leggono al massimo 200 ricette** (`.limit(200)`) prima di filtrare e ordinare. Con
  un catalogo più grande alcune ricette non sono mai proposte, e nessuno lo vede. La spec §13.6
  lo vieta («non troncare i candidati senza renderlo visibile»). Il motore valuta tutte le
  candidate.
- **«Appena cucinata»** oggi vale in quattro modi: ×0,15 in Sorprendimi e nella home, esclusa
  nella ruota, in fondo (14 giorni) in «Altre idee». Il §5.1 fa una regola sola per i consigli;
  «Altre idee» resta com'è (§11).
- **Le ricette proprie non pronte** (bozze, da rivedere) oggi possono uscire in Sorprendimi, nella
  ruota e nelle stanze; nella home della PR #37 no. Il motore le toglie ovunque (§4).

### Cosa prendiamo da Mealie

Il pianificatore di Mealie pesca a caso, in modo uniforme, tra le ricette che passano le
«regole» del giorno e del pasto (tag, categorie, alimenti). Non guarda gusti, storia, dispensa né
costo.

- **Prendiamo l'idea delle regole** per il calendario: «a colazione solo dolci», «il venerdì
  pesce». Da noi sono filtri rigidi (§4).
- **Il resto lo facciamo diversamente**: estrazione pesata invece che uniforme, con gusti,
  stagione, dispensa e costo. Prendiamo solo idee: niente codice (Mealie è AGPL).

## 3. Il percorso di una proposta

Ogni pagina chiede al motore la stessa cosa, con un contesto diverso:

1. **Il contesto**: chi è a tavola, quante persone, che giorno e che pasto, quale negozio e quale
   dispensa, se è acceso «Risparmio», quante proposte servono.
2. **I filtri rigidi** (§4) tolgono le ricette che non vanno. Quelle «da controllare» per le
   allergie e quelle appena cucinate restano da parte, in coda.
3. **Il peso** (§5): per ogni ricetta rimasta, i fattori moltiplicati.
4. **Il gruppo** (§6): se a tavola c'è più di una persona, i pesi personali si combinano.
5. **L'estrazione** (§7): sorteggio pesato con il seme (§9), varietà di categoria, una quota di
   ricette mai provate, giri senza fine dove la pagina non finisce mai.
6. **La frase** (§8): il perché di ogni proposta.

**Esempio.** Martedì 15 dicembre, sera. Bianca ha un account, è allergica alle arachidi, ha gli
spinaci che scadono domani (data confermata). Il catalogo ha 80 ricette.

- I filtri tolgono 3 ricette con arachidi e 1 «non rifarei». 2 restano «da controllare» (c'è
  «olio di semi», che può contenere arachidi): escono solo se le altre 74 non bastano.
- La lasagna di zucca: di stagione (×1,5), mai cucinata (×1,2): peso 1,8.
- Le tagliatelle agli spinaci: usano gli spinaci che scadono domani (×1,8); dei quattro
  ingredienti uno ce l'ha già (×1,125); sono di stagione (×1,5) e «rifarei» (×2,5): peso circa
  7,6.
- La caponata: melanzane chiaramente fuori stagione (×0,35): peso 0,35. Può uscire, ma raramente.
- In Sorprendimi le tagliatelle sono la prima carta circa una volta su dieci, contro una su 74 col
  caso; in media compaiono entro la quarta pagina del giro. Nella home, dove la prima si estrae con i pesi al
  quadrato, sono «la ricetta di oggi» circa due giorni su cinque. La frase è «Usa gli spinaci che
  scadono domani».

## 4. Filtri rigidi

Un filtro rigido non si supera mai: non si allenta per riempire la pagina, e la varietà non
riporta dentro una ricetta tolta (spec §13.3, §13.5). Se i filtri lasciano poche ricette, la
pagina mostra quelle che ci sono e lo dice; se non ne lasciano nessuna, propone di allargare i
filtri scelti, **mai** allergie, cibi che non mangi o «non rifarei».

Nell'ordine:

| # | Filtro | Cosa toglie | Note |
| --- | --- | --- | --- |
| 1 | **Visibilità** | Le ricette che chi guarda non può aprire | Pubbliche e proprie; in una stanza quelle visibili all'host e quelle condivise; in casa quelle dei membri condivise con la casa (`condivisione.md` §4). Un id estraneo risponde 404. |
| 2 | **Pronta** | Le ricette non pronte (bozze, da rivedere, archiviate) | Una ricetta da rivedere non è un'idea per stasera. Uguale ovunque dal 19/12/2026, anche per le proprie: `readyOnly` in `gate.ts` (§11). Prima lo faceva solo la home. |
| 3 | **Allergie, cibi che non mangi, dieta** (#24) | Ogni ricetta che *contiene* qualcosa che qualcuno a tavola non può mangiare | Unione dei vincoli di chi è a tavola, ospiti a tavola compresi (`condivisione.md` §7.1, §7.3); la dieta (vegetariano, vegano) nelle stanze come oggi, e nelle case. Un solo controllo, quello della PR #46 (`splitByDietary` sopra la compatibilità delle stanze). Le parole della riga possono aggiungere un allergene, mai toglierlo (`alimenti.md` §7.1). |
| 4 | **«Non rifarei»** | Una ricetta che qualcuno a tavola ha segnato «non rifarei» (l'ultimo giudizio) | È il veto. Nelle stanze vale solo per chi ha acceso «Usa i miei gusti» (§6). In «Altre idee» resta, perché lì si segue l'ordinamento dei filtri (decisione «Sorprendimi personale e senza fine»). |
| 5 | **Tempo** | Le ricette più lunghe del tempo scelto | Un tempo sconosciuto non passa un limite rigido (spec §7.5): la ricetta resta fuori, come oggi. |
| 6 | **Filtri scelti** | Categorie, occasione, difficoltà, extra, budget | Gli stessi di oggi: categorie, occasione e difficoltà nella query; extra e budget con `classify`, che dà *sicura*, *forse* (solo in «Forse vanno bene») o *fuori*. |
| 7 | **Regole del pasto** | Nel calendario: quello che la regola del giorno e del pasto non ammette | «A colazione solo colazioni e dolci», «il venerdì a cena pesce». Una regola usa categorie, occasioni, attributi e alimenti (o famiglie di alimenti, `alimenti.md` §3.2). |
| 8 | **Già presente** | Le ricette già sulla ruota, già nello stesso giorno del calendario | Per non proporre due volte la stessa cosa nello stesso posto. |

**Persone.** Il numero di persone non toglie ricette: fissa le dosi e il costo. Una ricetta con la
resa in persone si scala; una con la resa in pezzi o teglie resta, con l'avviso «La ricetta non dice
un numero preciso di persone: dosi come scritte», come oggi. Toglierle farebbe sparire buona parte degli import.

### Le ricette «da controllare»

Per le allergie una ricetta può essere *compatibile in base ai dati che abbiamo*, *da controllare*
(un ingrediente non riconosciuto, un'alternativa, e nella PR #46 anche un «può contenere») o
*contiene*. Il motore usa l'esito del controllo così com'è.

> **Da allineare fuori da qui.** La PR #46 mette i «può contenere» tra le «da controllare»;
> `alimenti.md` §7.1 propone che contino per escludere la ricetta. Lo decide il catalogo, non il
> motore: in tutti e due i casi il motore non li propone mai come sicuri.

Quelle da controllare non sono mai una proposta sicura:

- **escono solo dopo tutte le sicure**, sempre con il segno «Da controllare»;
- in Sorprendimi stanno in «Forse vanno bene», come nella PR #46;
- nella ruota e nella home riempiono solo i posti che le sicure lasciano vuoti;
- **nel calendario non vengono mai messe da sole** in un pasto: si possono scegliere a mano, con
  l'avviso.

## 5. Il peso: un fattore per ogni segnale

Il peso di una ricetta è il prodotto dei suoi fattori. Ogni fattore vale 1 quando non dice niente.
**Quello che non si sa vale 1, mai 0**: una ricetta senza dati di stagione non è fuori stagione,
una senza prezzo non costa zero.

```text
peso = gusti × stagione × feste × pasto × dispensa × costo × novità
```

Il peso finale sta **tra 0,01 e 25**. Il minimo tiene ogni ricetta estraibile, il massimo impedisce
a tanti segnali forti insieme di prendersi tutta la pagina. Con i fattori di oggi nessuna
combinazione esce da questi limiti (al massimo 20,25, al minimo circa 0,021 da quando c'è il pasto;
prima 0,016, con il vecchio ×0,15 di «appena cucinata»), quindi il passo di
spostamento del §11 non cambia niente. Con i fattori nuovi il limite entrerà in gioco: per esempio
una ricetta «rifarei», preferita, di Natale e di stagione che usa una cosa che scade domani
arriverebbe a 36 e vale 25.

### 5.1 Gusti e storia

Solo con un account. Sono i pesi di oggi, invariati:

| Segnale | Fattore |
| --- | --- |
| «Rifarei» (ultimo giudizio) | ×2,5 |
| Tra i preferiti | ×1,8 |
| «Così così» | ×0,6 |
| Stessa categoria di qualcosa cucinato oggi, ieri o l'altro ieri | ×0,5 |
| «Non rifarei» | filtro rigido (§4) |

**Appena cucinata** (oggi, ieri o l'altro ieri, giorni di calendario a Roma): **va in coda**.
Esce solo se le altre sicure non bastano a riempire la pagina. In Sorprendimi esce anche dal giro:
non torna alla fine di ogni giro come «ultima rimasta», ma solo quando il giro senza di lei non
basta per una pagina. Fino al 18/12/2026 in Sorprendimi e nella home valeva ×0,15: rara, ma
possibile anche quando c'erano decine di alternative. La issue chiede «mai la stessa del giorno
prima se ce ne sono altre», e la coda lo garantisce (decisione 3).

Quando ci sarà il calendario (#29), conta come «appena cucinata» anche quello che è già nel
calendario per domani o dopodomani: non ti proponiamo stasera la pasta al forno che hai messo per
domani.

### 5.2 Stagione

Dal catalogo degli alimenti (`alimenti.md` §7.2: mesi interi, in Italia, solo per frutta,
verdura e qualche pesce). Contano solo gli ingredienti obbligatori: facoltativi e alternative si
possono togliere o cambiare. Come nella PR #37:

| Caso | Fattore |
| --- | --- |
| Almeno un ingrediente di stagione, nessuno chiaramente fuori | ×1,5 |
| Almeno un ingrediente chiaramente fuori stagione (né nel mese prima né in quello dopo) | ×0,35 |
| Solo mesi vicini alla stagione, o nessun dato | ×1 |

Esempio: zucchine a dicembre, ×0,35; zucca a dicembre, ×1,5; pasta aglio e olio, ×1.

### 5.3 Feste e occasioni

Come nella PR #37, con il giorno a Roma:

| Finestra | Fattore |
| --- | --- |
| Natale (1/12–6/1), Capodanno (26/12–1/1), Pasqua (due settimane prima–Pasquetta), Halloween (20–31/10), San Valentino (7–14/2) | ×3 |
| Picnic, aprile–settembre | ×1,5 |

Più feste insieme contano una volta, con la finestra più stretta: il 28 dicembre una ricetta di
Natale e Capodanno vale ×3, non ×9.

### 5.4 Pasto e ora

Le ricette non hanno un pasto, hanno una o più categorie. Il fattore dice quanto una categoria va
bene per il pasto chiesto; con più categorie vale la più adatta (un «antipasto» che è anche
«piatto unico» va bene a cena):

| Categoria | Pranzo o cena | Colazione | Merenda |
| --- | --- | --- | --- |
| Primi, secondi, piatti unici | ×1 | ×0,2 | ×0,3 |
| Antipasti, contorni | ×0,6 | ×0,2 | ×0,5 |
| Aperitivi e snack | ×0,6 | ×0,3 | ×1,2 |
| Dolci | ×0,5 | ×1,5 | ×1,5 |
| Colazioni e merende | ×0,2 | ×2 | ×2 |
| Nessuna categoria | ×1 | ×1 | ×1 |

E il tempo, solo per un **pranzo in un giorno feriale** scelto nel calendario o con l'ora (vedi
sotto): più di 60 minuti ×0,6, fino a 30 minuti ×1,2. Un tempo sconosciuto vale ×1.

**Qual è il pasto?** (decisione 5)

- **Calendario**: quello del posto (colazione, pranzo, cena, merenda). Il quinto posto, il dolce,
  propone solo «dolci» con il fattore ×1 (`calendario.md` §3.2, 20/12/2026).
- **Sorprendimi e ruota**: il prossimo pasto principale, dall'ora a Roma: pranzo fino alle 15,
  poi cena. Colazione e merenda solo se la persona le sceglie: a chi decide la cena alle 9 di
  mattina non proponiamo cornetti.
- **Home**: «pasto principale», senza ora e senza il fattore del tempo, tutto il giorno. Così la
  home di un ospite resta la stessa dalla mattina alla sera.

Nel codice dal 19/12/2026. Cosa vuol dire «giorno feriale», dove cade il confine delle 15 e i
limiti esatti del tempo sono in `docs/decisions.md`, «Pasto e ora».

### 5.5 Dispensa e cose che scadono

Solo con un account e una dispensa (personale o di casa). Il segnale delle scadenze viene dal
progetto del frigo (`frigo.md` §8.1, PR #54) e da «Da ricomprare» (#30). Lo prendiamo com'è.

**Scadenze.** Per ogni alimento della dispensa, un segnale «da usare presto»: 1 se un lotto con
data confermata scade oggi o domani, 0,6 fra due o tre giorni, altrimenti 0. Sempre 0 per i lotti
senza data o già scaduti. Una ricetta prende il segnale più alto tra i suoi ingredienti, pesato da
quanto del lotto usa (`frigo.md` §8.1).

| Segnale | Fattore |
| --- | --- |
| Scadenze | 1 + 0,8 × segnale: da ×1 a ×1,8, come una preferita |
| Quota degli ingredienti obbligatori che hai già | da ×1 (nessuno) a ×1,5 (tutti); ×1 per una ricetta senza ingredienti obbligatori |

- **Scadenza** vuol dire una data stampata sulla confezione o confermata da te. Una durata
  stimata dal catalogo (`alimenti.md` §7.4) non basta: non spingiamo una ricetta per una scadenza
  che abbiamo indovinato noi (decisione 7).
- **Una quantità sconosciuta non conta come «ce l'hai»**: niente bonus, mai un numero inventato.
- Le cose che **stanno finendo** non danno bonus (`frigo.md` §8.1).
- In **«Svuota frigo»** la dispensa resta anche un filtro (al massimo N extra), come oggi. Il
  fattore lavora sopra il filtro.

### 5.6 Costo al negozio scelto

Si appoggia al progetto della spesa (#40, `spesa.md`) e ai prezzi delle catene (#28). Conta
solo il **costo comparabile per persona** allo stesso negozio: la spesa che manca, come in «Ho un
budget», con un totale completo. Un costo incompleto o sconosciuto vale ×1, mai «economico».

Con la dispensa, la spesa che manca è già più bassa per le ricette che usano quello che hai: il
costo si somma alla spinta della dispensa, ed è voluto, perché usare quello che hai fa anche
risparmiare.

Si guarda dove sta la ricetta tra quelle con un costo comparabile, dalla più economica (0) alla
più cara (1); con meno di due costi comparabili il fattore vale 1 per tutte:

| | Più economica | A metà | Più cara |
| --- | --- | --- | --- |
| **Di solito** | ×1,1 | ×1 | ×0,9 |
| **Con «Risparmio»** | ×2 | ×1 | ×0,5 |

**I gusti vengono prima** (decisione 2). Di solito il costo sposta una ricetta al massimo del 10%,
quindi conta solo tra ricette quasi alla pari: una ricetta che ti piace (×2,5) non viene mai
superata da una neutra perché costa meno. Con «Risparmio» il costo diventa un segnale forte: tra la
più economica e la più cara c'è un fattore 4, più di un «rifarei». È la scelta di chi lo accende.

«Risparmio» è oggi la modalità «Ho un budget» di Boh, scegli tu; poi sarà anche un interruttore
nel calendario e nella home di chi ha un account. La home degli ospiti non usa il costo (§9).

### 5.7 Novità

| Segnale | Fattore | Per chi |
| --- | --- | --- |
| Mai cucinata da te: nessuna cottura in tutto lo storico | ×1,2 | Account |
| Entrata nel catalogo negli ultimi 14 giorni (giorni a Roma) | ×1,2 | Tutti |

È una spinta leggera: l'esplorazione vera la fa la quota del §7.

### 5.8 Riepilogo dei pesi

| Fattore | Valori | Dati | Ospiti |
| --- | --- | --- | --- |
| Gusti e storia | 2,5 / 1,8 / 0,6 / 0,5; appena cucinata in coda | cotture, giudizi, preferiti | no |
| Stagione | 1,5 / 0,35 | mesi degli alimenti | sì |
| Feste | 3 / 1,5 | il giorno | sì |
| Pasto e ora | 0,2–2; tempo 0,6 / 1,2 | categoria, pasto, tempo | sì |
| Dispensa | fino a 1,8 per le scadenze, fino a 1,5 per quello che hai | lotti, date confermate | no |
| Costo | 0,9–1,1; con «Risparmio» 0,5–2 | preventivo al negozio | no nella home; sì in Sorprendimi con un negozio |
| Novità | 1,2 / 1,2 | cotture, data d'ingresso | solo «nuova nel catalogo» |

Sono pesi di partenza. Si cambiano solo con la simulazione del §10 davanti, e ogni cambio va in
`docs/decisions.md`.

## 6. Gruppi: «non dispiace a nessuno»

Quando a tavola c'è più di una persona (una coppia, una casa, una stanza), i fattori si dividono
in due:

- **personali**: gusti e storia, novità «mai cucinata». Ognuno ha i suoi;
- **della tavola**: stagione, feste, pasto, dispensa, costo, «nuova nel catalogo». Uguali per
  tutti.

**La regola** (decisione 1): conta la persona meno contenta. A parità, un po' la media.

```text
personale del gruppo = minimo + 0,1 × (media − minimo)
peso = personale del gruppo × fattori della tavola
```

Minimo e media si fanno **solo tra le persone di cui sappiamo qualcosa**: un account con almeno un
giudizio o un preferito, e nelle stanze solo se ha acceso «Usa i miei gusti» (decisione 14). Chi
non ha dati (un ospite, un account appena creato) non abbassa i gusti degli altri: non sapere non
è «non mi piace». Se a tavola nessuno ha dati, il personale vale 1.

E prima di tutto, nei filtri rigidi (§4):

- **il veto**: un «non rifarei» di chiunque a tavola toglie la ricetta;
- **le allergie** di chiunque a tavola la tolgono;
- **appena cucinata** da chiunque a tavola va in coda.

**Esempio.** Bianca e Giulia. La carbonara: Bianca «rifarei» (2,5), Giulia «così così» (0,6).

- Con la media sarebbe 1,55: una buona proposta, ma Giulia non ne è contenta.
- Con «non dispiace a nessuno»: 0,6 + 0,1 × (1,55 − 0,6) ≈ 0,70. Esce, ma dopo le ricette che
  vanno bene a tutte e due.
- Il risotto alla zucca, preferito di tutte e due (1,8 e 1,8): 1,8. Esce prima.

Perché non la media: con la media una persona entusiasta copre una che non è contenta, e la sera
dopo si litiga. Il minimo protegge chi ha gusti più stretti. La piccola parte di media serve solo
a preferire, tra due ricette che vanno bene a tutti, quella che a qualcuno piace di più.

**Chi non ha un account** (un ospite in una stanza, un ospite a tavola in casa) non ha gusti
salvati: non entra nel minimo. Le sue esigenze scritte contano nei filtri rigidi.

**Chi è a tavola, pagina per pagina** (decisione 13):

- **Sorprendimi, ruota e home**: solo tu, anche se sei in una casa. Sono pagine tue.
- **Calendario di casa e consigli di casa**: chi è «A tavola» nel pasto; fuori dal calendario tutti
  i membri attivi (`condivisione.md` §7.1).
- **Stanze**: i membri inclusi e i commensali rappresentati dall'host, come per i vincoli.

**Dove si usano i gusti degli altri.**

- **Case**: sì, come deciso in `condivisione.md` §7.2. I gusti restano personali; il motore usa
  solo il numero, mai il dettaglio.
- **Stanze**: solo per chi lo accetta entrando, con l'interruttore «Usa i miei gusti per i
  suggerimenti», **spento di default** (decisione 6). Questo vale per i pesi, per il veto e per
  «appena cucinata». Una stanza è aperta anche a sconosciuti con il link: una ricetta che sparisce
  può far capire chi l'ha bocciata.
- Il voto delle stanze non cambia: il motore propone le candidate all'host, poi decidono i voti
  con le regole della spec §14.5.

Nel codice dal 20/12/2026 per le stanze (`group.ts`, `room.ts`, `planRoomSuggestions`), con
l'interruttore «Usa i miei gusti per i suggerimenti» in ingresso e nel pannello «Per te». Le
scelte che il documento non diceva sono in `docs/decisions.md`, «Le stanze passano dal motore».

**Quello che il gruppo può dedurre.** Come per le allergie (`condivisione.md` §7.1): in due, se una
ricetta che mi piace non esce mai, posso pensare che l'altra l'abbia bocciata. Non si può evitare
senza rendere il veto inaffidabile. La frase non nomina mai il giudizio di una persona (§8).
Nelle stanze l'host può anche cercare una ricetta per nome e vedere che non esce: sa che qualcuno
l'ha bocciata, in una stanza di qualsiasi grandezza, non chi (`docs/decisions.md`, «Le stanze
passano dal motore»).

## 7. Varietà ed esplorazione

**Niente pagina tutta uguale.** Dopo il sorteggio, una ricetta per categoria finché si può
(come oggi in Sorprendimi e nella home). La varietà riordina soltanto: non riporta mai dentro una
ricetta tolta da un filtro o fuori budget (spec §13.5).

**Una quota di ricette mai provate.** Con un account, almeno una proposta su tre è una ricetta mai
cucinata, se ce ne sono (decisione 8). In un gruppo, «mai provata» vuol dire mai cucinata da
nessuno a tavola di cui sappiamo qualcosa.

| Proposte nella pagina | Mai provate, almeno |
| --- | --- |
| 3 (Sorprendimi) | 1 |
| 9 (home) | 3 |
| 8–12 (ruota) | 3–4 |
| una settimana di calendario (14 pasti) | 5 |

- La quota decide **quali** ricette sono nella pagina, non **dove**: dopo il sorteggio la pagina si
  rimette nell'ordine dei pesi. La ricetta di oggi resta quella estratta per prima con i pesi al
  quadrato, mai provata o no.
- La quota pesca solo tra le sicure: non porta mai avanti una «da controllare» o una in coda.
- Senza mai provate, niente quota. Gli ospiti non hanno storia, quindi per loro niente quota.
- In Sorprendimi la quota lavora tra le fresche del giro: anticipa le mai provate all'inizio del
  giro, ma non riporta in un giro una mai provata che ha già mostrato.

Nel codice dal 20/12/2026 per Sorprendimi, home e ruota (`draw.ts`, `untriedQuota`); nella ruota
vale su quello che «Riempila» aggiunge. Nelle stanze dal 20/12/2026, sui 24 suggerimenti dell'host
(8 mai provate), quando a tavola c'è almeno un account con «Usa i miei gusti» acceso. Le scelte che il documento non diceva sono in
`docs/decisions.md`, «Quota di mai provate».

**Non finisce mai.** Dove la pagina può continuare (Sorprendimi, Altre idee), si va a giri come
oggi (`takeEndless`, decisione «Sorprendimi personale e senza fine»): in un giro ogni ricetta
esce una volta, poi il giro ricomincia, e la pagina dopo cambia sempre almeno una carta. Le
ricette in coda non fanno parte del giro (§5.1).

**Dove i posti sono fissi** (home, ruota, calendario) non ci sono giri, ma:

- **home**: la ricetta di oggi non è la stessa di ieri. Il motore ricalcola la prima di ieri, con il
  seme di ieri, e non la mette al primo posto; può restare tra le altre otto. È un ricalcolo con i
  dati di oggi: se nel frattempo hai cucinato o giudicato qualcosa, può non coincidere con quella
  che hai visto ieri, ed è accettabile;
- **ruota**: le ricette già sulla ruota restano fuori (§4, filtro 8);
- **calendario**: la settimana si estrae tutta insieme, un pasto dopo l'altro. In una settimana una
  ricetta esce al massimo una volta, e la stessa categoria non va in due pasti principali di
  seguito, se si può. «Rigenera» su un pasto ne estrae un altro con le stesse regole, senza toccare
  il resto della settimana.

## 8. La frase: perché te la proponiamo

Ogni proposta mostra **al massimo una frase**. Se nessun fattore l'ha spinta sopra 1, non c'è
frase: niente frasi di riempimento (`docs/design.md`, regola 14). Le frasi corrispondono ai
fattori usati (spec §13.4).

**Le scadenze parlano per prime**, quando ci sono: sono le uniche che chiedono di fare qualcosa
presto. Altrimenti parla il fattore che ha spinto di più; a parità vince l'ordine della tabella.

| Fattore | Frase | Forza |
| --- | --- | --- |
| Scadenze | «Usa spinaci, da finire entro domani» | sempre per prima |
| Feste | «Per Natale», «Per Capodanno», «Per un picnic» | 3 o 1,5 |
| Gusti | «Ti era piaciuta», «Tra i tuoi preferiti» | 2,5 o 1,8 |
| Risparmio | «Tra le più economiche al Mercato Bio» | fino a 2, solo con «Risparmio» |
| Pasto | «Per colazione», «Per merenda», «Veloce per un pranzo in settimana» | fino a 2 |
| Stagione | «Di stagione» | 1,5 |
| Dispensa | «Hai già 4 ingredienti su 5» | fino a 1,5 |
| Novità | «Non l'hai mai provata», «Nuova nel catalogo» | 1,2 |
| Varietà | «Qualcosa di diverso da ieri» | vedi sotto |

- **«Qualcosa di diverso da ieri»** è l'unica eccezione, come oggi: la varietà non spinge la
  ricetta (trattiene le altre), ma la frase compare quando nessun altro fattore parla e oggi,
  ieri o l'altro ieri hai cucinato una categoria diversa. È vera, ed è l'unica frase possibile
  senza un fattore sopra 1.
- **Mai lodare quello che il peso trattiene**: una ricetta appena cucinata non dice «Ti era
  piaciuta».
- **Nei gruppi** la frase è della tavola, mai di una persona: «Piace a tutti e due», «Va bene a
  tutti», «Per Natale». Mai «Giulia l'ha segnata…» (`condivisione.md` §7.2). «Piace a tutti» solo
  se i **gusti** (rifarei o preferita, non la novità) di ognuno con dati sono sopra 1.
- **«Da controllare»** non è la frase: è un segno a parte, sempre visibile, come oggi.
- **Le righe di fatto restano** dove ci sono oggi (ingredienti da comprare, tempo, costo, resa non
  in persone): dicono com'è la ricetta, non perché te la proponiamo.
- Il costo con «Risparmio» spento non parla mai: sposta poco, e dirlo sarebbe esagerare.

## 9. Uguale per tutti o personale: semi e determinismo

Il motore è **puro**: stessi dati e stesso seme, stesse proposte. Non tira dadi da solo: il seme
arriva da fuori, e l'ordine in cui il database restituisce le ricette non conta (si ordinano per id
prima del sorteggio).

| Dove | Seme | Effetto |
| --- | --- | --- |
| Home, ospite | il giorno a Roma | **La stessa per tutti gli ospiti, tutto il giorno.** Senza ora, senza costo, con «nuova nel catalogo» contata a giorni. Cambia solo se cambia il catalogo pubblico. |
| Home, account | il giorno a Roma + l'account | Personale, stabile tutto il giorno; cambia se cucini, giudichi, aggiungi un preferito o cambiano i prezzi del tuo negozio. |
| Sorprendimi | la sessione + il numero di pescate (dal browser, come oggi) | Ogni «Sorprendimi» dà una pagina nuova; ricaricare la stessa pescata allo stesso pasto dà la stessa pagina (alle 15 il pasto passa a cena, e un pranzo feriale pesa anche il tempo: §5.4). |
| Ruota | uno a caso sul server, come nella PR #46 (il browser oggi non ne manda) | Ogni «Riempila» dà idee nuove. |
| Calendario | la casa o l'account + la settimana; per «Rigenera» anche il pasto e quante volte l'hai premuto | Riaprire il calendario non rimescola niente. |
| Stanza | la stanza + le sue impostazioni | I suggerimenti li vede solo l'host: riaprendoli trova gli stessi, e cambiano quando cambiano le impostazioni. I membri vedono le candidate del round, che l'host ha scelto. |

- Il giorno è sempre quello di Roma, come per «appena cucinata» e per le feste.
- L'ora conta solo per scegliere il pasto in Sorprendimi e nella ruota (§5.4), mai nella home.
- Un seme che contiene l'account resta sul server: nel browser non arriva.

## 10. Come si misura

Senza dati veri: utenti, ricette, dispense e prezzi sono tutti sintetici.

### 10.1 La simulazione

Un programma crea:

- **un catalogo sintetico** di 150 ricette, con categorie, occasioni, ingredienti con i loro mesi
  di stagione e allergeni, tempi, costi;
- **40 persone sintetiche**, ognuna con:
  - **sapori nascosti**: quanto le piace ogni categoria e ogni ingrediente principale;
  - **un ritmo**: quante sere a settimana cucina;
  - **allergie** (per un quarto delle persone);
  - una dispensa che si riempie e si svuota;
- **10 coppie e 5 case** fatte con queste persone.

Poi simula un anno, giorno per giorno. Ogni giorno il motore propone. La persona cucina la prima
proposta che le piace secondo i suoi sapori nascosti, e la giudica (rifarei, così così, non
rifarei) sempre secondo quelli. Il motore impara solo da quello che la persona fa, come nella
realtà.

Cosa misuriamo, e cosa ci aspettiamo:

| Misura | Obiettivo |
| --- | --- |
| Allergeni proposti | **0**, sempre |
| Ricetta di uno degli ultimi tre giorni, quando c'erano altre sicure | **0** |
| Proposte che piacciono (sapore nascosto sopra la media) | più del caso uniforme, dopo un mese almeno +30% |
| Ricette di stagione a dicembre e a luglio | più del caso; quelle chiaramente fuori stagione meno di metà del caso |
| Ricette viste in 30 giorni | almeno il 60% del catalogo compatibile |
| Mai provate in pagina, con un account | almeno una su tre, finché ce ne sono |
| Gruppi: la persona meno contenta | meglio che con la media; la media del gruppo al massimo il 10% sotto |
| Cose in scadenza usate prima della data | più del caso |
| Con «Risparmio» spento: proposte cambiate dal costo | solo tra ricette con pesi a meno di un quarto di distanza |

I numeri si guardano a ogni cambio di pesi: una tabella prima e dopo va nella PR.

### 10.2 I test di proprietà

Test che generano migliaia di casi a caso (con un seme, quindi ripetibili) e controllano che una
regola valga **sempre**:

1. **Mai un allergene**: nessuna proposta contiene qualcosa che qualcuno a tavola non può
   mangiare.
2. **Mai «da controllare» prima di una sicura.**
3. **Mai la stessa di ieri se ce ne sono altre**: una ricetta cucinata negli ultimi tre giorni
   non esce finché le altre sicure bastano a riempire la pagina.
4. **Il veto**: un «non rifarei» di chiunque a tavola (nelle stanze: di chiunque abbia acceso «Usa
   i miei gusti») non esce mai. Aggiungere una persona a tavola non riporta mai dentro una ricetta
   tolta.
5. **La stagione conta**: a parità di tutto il resto, una ricetta di stagione esce prima più
   spesso di una fuori stagione (su molti semi).
6. **Più peso, più probabilità**: alzare un fattore non abbassa mai la probabilità di uscire per
   prima.
7. **Ignoto resta neutro**: una ricetta senza dati di stagione, prezzo o tempo ha lo stesso peso
   di una identica con il dato neutro.
8. **Stessi dati e stesso seme, stesse proposte**, anche con le ricette in un altro ordine.
9. **Ospiti**: a qualsiasi ora dello stesso giorno, la stessa home.
10. **La frase dice il vero**: c'è una frase solo se il suo fattore ha spinto la ricetta sopra 1,
    tranne «Qualcosa di diverso da ieri», che compare solo quando è vera e nessun'altra parla.
11. **Senza fine**: se le compatibili bastano per una pagina, la pagina è piena e cambia sempre
    almeno una carta.
12. **I gusti prima del costo**: con «Risparmio» spento, scambiare i prezzi di due ricette i cui
    pesi senza il costo distano più di un quarto non cambia quale delle due pesa di più. Il costo
    sposta al massimo da ×0,9 a ×1,1, cioè del 22%.

## 11. Come ci arriviamo senza rompere niente

Un passo alla volta, ognuno con la sua PR:

1. **Fotografia.** Prima di toccare il codice: test che fissano le proposte di oggi (Sorprendimi,
   home della PR #37, ruota della PR #46) su cataloghi sintetici e semi fissi.
2. **Spostare senza cambiare.** Il codice va in un solo posto, `packages/domain/src/recommend/`.
   I nomi di oggi restano come rimandi. Le fotografie devono restare identiche.
3. **Allergie nella home.** Quando le PR #37 e #46 sono entrate, la home passa dal filtro unico.
4. **Cambi di comportamento**, uno per PR, ognuno con la sua voce in `docs/decisions.md`:
   - appena cucinata in coda (decisione 3), fatto il 19/12/2026;
   - solo ricette pronte anche in Sorprendimi, ruota e stanze (§4, filtro 2), fatto il 19/12/2026;
   - pasto e ora (decisione 5), fatto il 19/12/2026;
   - quota di mai provate (decisione 8), fatto il 20/12/2026;
   - le stanze passano dal motore, senza il limite di 200 ricette, fatto il 20/12/2026.
5. **Dispensa e costo** entrano dopo il codice del frigo (#41, #30) e della spesa (#40, #28). Le
   scadenze sono fatte il 22/12/2026 (`docs/decisions.md`, «Frigo, passo 7»); la quota di
   ingredienti che hai già e il costo no.
6. **Il calendario** (#29) nasce già sul motore, con le regole del pasto.

**«Altre idee» e il catalogo restano ricerca**, non consigli: seguono l'ordinamento spiegabile
della spec §13.4, con le recenti dei 14 giorni in fondo, e non usano i pesi (decisione 10).
Condividono con il motore solo i filtri rigidi e i giri.

## 12. Decisioni

Le domande aperte di questo documento. La proprietaria le ha affidate all'agente, che le ha decise
così, scegliendo ogni volta l'opzione più prudente. Ognuna si può cambiare: basta dirlo, e il
documento si aggiorna prima del codice.

1. **Gruppi: «piace un po' a tutti» o «non dispiace a nessuno»?** «Non dispiace a nessuno»:
   conta la persona meno contenta, con un decimo della media per gli spareggi. Un «non rifarei» di
   chiunque a tavola toglie la ricetta (§6).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
2. **Quanto pesa il risparmio rispetto ai gusti?** Poco: i gusti vengono prima. Di solito il costo
   sposta la ricetta al massimo del 10% in su o in giù, quindi conta solo tra ricette quasi alla
   pari. Con «Risparmio» acceso diventa un segnale forte (da ×0,5 a ×2). Un costo sconosciuto non
   è mai «economico» (§5.6).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
3. **Appena cucinata.** Una ricetta cucinata oggi, ieri o l'altro ieri va in coda ovunque, ed esce
   anche dal giro di Sorprendimi: esce solo se le altre sicure non bastano. Prima era ×0,15 in
   Sorprendimi e nella home: rara, ma possibile anche con decine di alternative (§5.1).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
4. **«Da controllare» per le allergie.** Mai prima di una ricetta sicura, sempre segnata. Nel
   calendario non viene mai messa da sola in un pasto (§4).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
5. **Il pasto.** La home propone per il pasto principale tutto il giorno, senza guardare l'ora:
   così gli ospiti vedono la stessa home dalla mattina alla sera. Sorprendimi e ruota propongono
   per il prossimo pasto principale (pranzo fino alle 15, poi cena); colazione e merenda solo se
   scelte, o nel calendario (§5.4).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
6. **I gusti degli altri.** In casa contano, come già deciso in `condivisione.md`. In una stanza
   contano (pesi, veto, appena cucinata) solo per chi accende «Usa i miei gusti per i
   suggerimenti» entrando, spento di default (§6).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
7. **Scadenze.** Spingono una ricetta solo con una data stampata o confermata da te, non con una
   durata stimata dal catalogo. Il fattore è quello proposto da `frigo.md`: fino a ×1,8 (§5.5).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
8. **Quota di mai provate.** Con un account, almeno una proposta su tre è una ricetta mai
   cucinata, se ce ne sono. La quota sceglie quali ricette entrano, non il loro posto (§7).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
9. **Limiti del peso.** Tra 0,01 e 25: ogni ricetta resta estraibile e nessuna combinazione si
   prende tutta la pagina. Con i fattori di oggi i limiti non scattano mai; con quelli nuovi sì
   (§5).
   *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
10. **«Altre idee» resta ricerca.** Segue l'ordinamento della spec §13.4, senza pesi; usa solo i
    filtri rigidi e i giri del motore (§11).
    *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
11. **Regole del pasto nel calendario.** Sono filtri rigidi, come in Mealie. Se una regola lascia
    un pasto senza ricette, il calendario lo dice e propone di allargare la regola, mai allergie o
    «non rifarei» (§4).
    *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
12. **Non registriamo cosa ti abbiamo mostrato.** Il motore non salva le proposte viste per
    imparare da quelle ignorate: impara solo da cotture, giudizi e preferiti. Meno dati, meno
    sorprese. Se un giorno servisse, sarà una decisione a parte (§10).
    *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
13. **Chi è a tavola fuori dal calendario.** Sorprendimi, ruota e home sono tue anche se sei in una
    casa: contano solo i tuoi gusti e le tue esigenze. La tavola di casa vale nel calendario di casa
    e nei consigli di casa (§6).
    *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*
14. **Chi non ha dati non abbassa gli altri.** Nel gruppo, minimo e media si fanno tra le persone
    con almeno un giudizio o un preferito. Un ospite o un account nuovo non trascina tutto a 1
    (§6).
    *Deciso su delega della proprietaria, 18/12/2026, si può cambiare.*

## Appendice: per chi scrive il codice

### A.1 Il modulo

Tutto in `packages/domain/src/recommend/`, puro: niente React, ORM o client HTTP
(`AGENTS.md`). L'API carica i dati e chiama il motore.

| File | Contenuto | Da dove viene |
| --- | --- | --- |
| `context.ts` | `RecommendContext`: `day` (YYYY-MM-DD, Roma), `meal`, `weekday`, `table` (le persone a tavola con i loro profili), `servings` (le porzioni), `saving` (Risparmio), `count`, `seed`, `history` | nuovo |
| `gate.ts` | filtri rigidi: `readyOnly` (solo pronte), `splitByDietary`, veto, regole del pasto, già presenti; restituisce `{ propose, queued, toCheck, excluded }` | `dietary/gate.ts` (PR #46), il filtro della ruota |
| `taste.ts` | `tasteProfile`, `CookedEntry`, i pesi dei gusti | `search/taste.ts` |
| `factors.ts` | un fattore per segnale, ognuno `(candidata, contesto) → { value, reason? }` | `recommend.ts` della PR #37 (`occasionsOn`, `easterSunday`, `recipeSeason`) |
| `group.ts` | `combinePersonal(values: number[])` | nuovo |
| `draw.ts` | `hash`, `rng`, `drawOrder`, `takeEndless`, la quota | `search/surprise.ts` (e `seededDraw`, che esiste solo nella PR #37) |
| `explain.ts` | la frase | `tasteReason`, `scoreForToday` |
| `index.ts` | `recommend()` | nuovo |

```ts
export interface RecommendCandidate {
  id: string;
  /** Solo "ready" entra (filtro 2, `readyOnly`). */
  status: RecipeStatus;
  /** Tutte le categorie: il fattore del pasto prende la più adatta, la varietà la principale. */
  categories: readonly Category[];
  occasions: readonly Occasion[];
  /** Mesi di stagione degli ingredienti obbligatori che li hanno. */
  produce: ReadonlyArray<{ months: readonly number[] }>;
  totalMinutes: number | null;
  /** Allergie, cibi evitati e dieta: null senza vincoli. */
  dietary: CompatibilityStatus | null;
  /** Esito di `classify`: solo "strict" entra nelle proposte; "indicative" resta alla ricerca («Forse vanno bene»). */
  verdict: Verdict["kind"];
  /** Giorno d'ingresso nel catalogo, YYYY-MM-DD a Roma. */
  addedDay: string;
  /** Spesa che manca per persona al negozio scelto, centesimi interi; null se ignota o incompleta. */
  comparableCentsPerPerson: number | null;
  pantry: { requiredGroups: number; availableGroups: number; useSoon: number } | null;
}

export function recommend<T extends RecommendCandidate>(
  candidates: readonly T[],
  ctx: RecommendContext,
): { picks: Array<{ candidate: T; weight: number; reason: Reason | null; toCheck: boolean }>; newRound: boolean; poolSize: number; excludedCount: number };
```

Le candidate `indicative` non passano dal motore: la ricerca continua a mostrarle in «Forse vanno
bene» con il suo ordinamento, come oggi.

### A.2 La formula

Per la candidata `c`, il contesto `x` e le persone a tavola `P`:

```text
personale(p, c) = gusti(p, c) × novità_personale(p, c)
  gusti      = prodotto dei pesi che valgono:
               2,5 se rifarei; 1,8 se preferita; 0,6 se così così;
               0,5 se stessa categoria di qualcosa cucinato 0–2 giorni fa
  novità     = 1,2 se p non l'ha mai cucinata (in tutto lo storico), altrimenti 1

D = persone di P con dati (almeno un giudizio o un preferito; nelle stanze anche il consenso)
gruppo(c) = 1                              se D è vuoto
          = m + 0,1 × (media − m)          m = min_{p∈D} personale(p, c), media su D
            (con una persona sola: gruppo = personale)

tavola(c, x) = stagione × festa × pasto × dispensa × costo × nuova_nel_catalogo
  stagione   = 1,5 | 0,35 | 1          (recipeSeason della PR #37)
  festa      = max dei pesi delle finestre attive con un'occasione della ricetta, altrimenti 1
  pasto      = max sulle categorie di MEAL[categoria][pasto]; 1 senza categorie
               (nella home la colonna «pranzo o cena», §5.4)
               × tempo (solo pranzo feriale, mai nella home: >60 min 0,6; ≤30 min 1,2; ignoto 1)
  dispensa   = (1 + 0,8 × useSoon) × (requiredGroups > 0 ? 1 + 0,5 × availableGroups / requiredGroups : 1)
               useSoon ∈ [0, 1] da frigo.md §8.1 (solo date confermate; 0 per lotti scaduti)
  costo      = 1 se meno di due candidate hanno un costo comparabile, o nella home degli ospiti
               altrimenti 1,1 − 0,2 × r; con Risparmio 2^(1 − 2r)
               r = posizione / (n − 1) nell'ordine per costo crescente, a parità per id
               (0 = più economica, 1 = più cara); senza costo comparabile: 1
  nuova      = 1,2 se addedDay è tra gli ultimi 14 giorni a Roma

peso(c) = clamp(gruppo(c) × tavola(c, x), 0,01, 25)
```

Ognuno dei pesi è una costante esportata (`RECOMMEND_WEIGHTS`), come oggi `SURPRISE_WEIGHTS` e
`TODAY_WEIGHTS`: un test fallisce se cambia senza aggiornare `docs/decisions.md`.

### A.3 L'estrazione

1. `gate` divide le candidate. `queued` sono le sicure appena cucinate da qualcuno a tavola (con
   dati, e nelle stanze con il consenso) e, con il calendario, quelle già messe per domani o
   dopodomani.
2. Ordine dei gruppi: `propose`, poi `queued`, poi `toCheck`. Un gruppo successivo entra solo per i
   posti che il precedente lascia vuoti.
3. Dentro ogni gruppo: chiavi di Efraimidis–Spirakis `−ln(1 − u) / peso`, `u` dal PRNG con il
   seme, candidate ordinate per id prima di estrarre (come `drawOrder`).
4. Quota: dentro `propose`, `ceil(count / 3)` posti si riservano alle mai cucinate (con un
   account; nei gruppi, se c'è almeno una persona con dati), estratte con gli stessi pesi; il resto
   tra tutte. Nel codice (`drawOrder`): si estrae la pagina come sempre e, se non ha abbastanza
   mai cucinate, le ultime scelte che non lo sono lasciano il posto alle prime mai cucinate
   dell'estrazione; senza varietà sono le stesse ricette. Poi la pagina si
   riordina per chiave, e la varietà per categoria vale su tutta la pagina, quota compresa.
5. Home: la prima si estrae con i pesi al quadrato (`TODAY_FIRST_POWER` della PR #37), escludendo
   solo per il primo posto la prima di ieri (ricalcolata con `today:${ieri}…`).
6. Pagine senza fine: `takeEndless` con l'ordine sopra come funzione `order`, ma con il pool del
   giro fatto di `propose`. `queued` e `toCheck` completano una pagina solo quando `propose`
   (fresche e già viste comprese) non basta per `count`.
7. Calendario: estrazione sequenziale dei pasti della settimana con un solo seme di settimana;
   ogni pasto vede quelli già estratti (al massimo una volta per ricetta, categorie non di seguito,
   quota sulla settimana). «Rigenera» estrae solo quel pasto con il suo seme, tenendo fermi gli
   altri.

### A.4 Semi

| Dove | Seme |
| --- | --- |
| Home, ospite | `today:${day}` |
| Home, account | `today:${day}:${principalId}` |
| Sorprendimi | `${sessionSeed}:${draw}` (browser, come oggi) + `exclude` e `onScreen`, come in `pickSurprise` |
| Ruota | `body.seed ?? randomBytes(8)` (PR #46); il browser oggi non lo manda |
| Calendario, settimana | `plan:${ownerId}:${weekStart}:${day}:${slot}:0` (`ownerId` = casa o account) |
| Calendario, «Rigenera» | `plan:${ownerId}:${weekStart}:${day}:${slot}:${regenerations}` |
| Stanza | `room:${roomId}:${hash(impostazioni)}` |

`day` è sempre `zonedDate(now, "Europe/Rome")`. Nessun `Math.random` o `Date.now()` nel dominio.

### A.5 Dati che l'API carica

Un solo caricatore, `loadRecommendInputs(db, { principalIds, houseId, pantryId, salesContextId, now })`,
al posto di `loadCooked` (oggi in `routes/search.ts`, nella PR #37 spostato in
`apps/api/src/search/taste.ts` e usato anche da `routes/wheel.ts` della PR #46):

- cotture degli ultimi 60 giorni più quelle più vecchie con un giudizio, preferiti: **per ogni
  query `ownerPrincipalId IN (persone a tavola)`**, e solo per le persone che hanno dato il
  consenso (stanze) o che sono membri attivi (case);
- **l'insieme delle ricette mai cucinate**: una query `SELECT DISTINCT recipe_id` su tutte le
  cotture delle stesse persone, senza limite di tempo, per la novità e la quota (`loadTried`, con
  una persona, dal 20/12/2026). Le cotture dei
  60 giorni non bastano: una ricetta cucinata 90 giorni fa senza giudizio sembrerebbe nuova;
- vincoli: unione già calcolata sul server; non arrivano mai al browser;
- stagione: `ingredients.season_months` delle righe obbligatorie senza alternative (PR #37);
- dispensa e scadenze: dal modello di `frigo.md` (#41), solo lotti della dispensa scelta;
- costo: `evaluateBatch` come oggi, su tutte le candidate prima di paginare (spec §13.6).

Le stanze smettono di usare `.limit(200)` (dal 20/12/2026): il motore guarda tutte le candidate
visibili all'host, e il costo si calcola su tutte prima del sorteggio. Se un giorno il catalogo supera i
limiti della spec §13.6, il taglio va reso visibile.

### A.6 Le fotografie e i test

- `recommend/golden.test.ts`: cataloghi sintetici fissi (10, 36, 80 ricette) e semi fissi;
  confronta le proposte di `pickSurprise`, `picksForToday`, `planWheelFill` prima e dopo lo
  spostamento. Ogni cambio di comportamento del §11.4 aggiorna le fotografie nella sua PR, con
  la ragione nel messaggio.
- `recommend/properties.test.ts`: le 12 proprietà del §10.2. Un generatore nostro con il PRNG di
  `draw.ts` (niente dipendenza nuova): 2.000 casi per proprietà, seme fisso, il seme del caso che
  fallisce nel messaggio.
- `recommend/simulate.ts` e `pnpm --filter @boh/domain sim:consigli`: la simulazione del §10.1, con
  la tabella delle misure in uscita. Una versione corta (60 giorni, 10 persone) gira in `pnpm
  test` e controlla solo gli zeri (allergeni, ripetizioni); quella lunga si lancia a mano prima di
  cambiare un peso.

### A.7 Cosa resta fuori

- Pesi imparati da un modello: la spec §13.4 non li vuole nella R1, e con pochi utenti non si
  imparerebbe niente.
- Ingrediente principale per la varietà (spec §13.5): arriva quando il catalogo ha le famiglie
  (`alimenti.md` §3.2). Fino ad allora la varietà è per categoria.
- Valori nutrizionali e calorie.
