# Boh, fame. — Specifica completa di prodotto e implementazione React

**Versione:** 1.0  
**Data:** 16 dicembre 2026  
**Lingua dell'interfaccia e dei contenuti iniziali:** italiano  
**Destinazione:** documento da discutere e utilizzare con un'altra AI o con uno sviluppatore per realizzare il progetto.  
**Tipo di progetto:** nuovo sito web responsive in React, accessibile dal browser senza installazione.  
**Stato:** specifica implementabile per il nucleo del prodotto; attivazione delle fonti esterne subordinata alle verifiche descritte nel documento.

> **Idea in una frase:** apri Boh, fame. quando non sai cosa cucinare e ottieni poche proposte sensate in base alle persone, al tempo, alla voglia di cucinare, agli ingredienti disponibili e alla spesa da sostenere nel negozio scelto.

Questo file riunisce specifica di prodotto, regole di dominio, interfaccia, architettura, modello dati, contratti API, verifiche e roadmap. Non è un'implementazione e non dichiara già funzionanti integrazioni che non sono state provate.

## Indice

1. [Istruzioni per chi implementa](#1-istruzioni-per-chi-implementa)
2. [Requisiti confermati e decisioni progettuali](#2-requisiti-confermati-e-decisioni-progettuali)
3. [Ambito e rilasci](#3-ambito-e-rilasci)
4. [Esperienza principale e navigazione](#4-esperienza-principale-e-navigazione)
5. [Schermate e componenti](#5-schermate-e-componenti)
6. [Identità visiva e accessibilità](#6-identità-visiva-e-accessibilità)
7. [Catalogo e struttura delle ricette](#7-catalogo-e-struttura-delle-ricette)
8. [Importazione e gestione delle fonti](#8-importazione-e-gestione-delle-fonti)
9. [Normalizzazione degli ingredienti](#9-normalizzazione-degli-ingredienti)
10. [Dispense e ingredienti disponibili](#10-dispense-e-ingredienti-disponibili)
11. [Negozi, prodotti e osservazioni di prezzo](#11-negozi-prodotti-e-osservazioni-di-prezzo)
12. [Motore dei costi e del budget](#12-motore-dei-costi-e-del-budget)
13. [Ricerca, filtri e suggerimenti](#13-ricerca-filtri-e-suggerimenti)
14. [Modalità gruppo](#14-modalità-gruppo)
15. [Liste della spesa](#15-liste-della-spesa)
16. [Modalità cucina, preferiti e storico](#16-modalità-cucina-preferiti-e-storico)
17. [Funzionalità successive già previste](#17-funzionalità-successive-già-previste)
18. [Architettura React e backend](#18-architettura-react-e-backend)
19. [Modello dei dati](#19-modello-dei-dati)
20. [Contratti API](#20-contratti-api)
21. [Stato del frontend e concorrenza](#21-stato-del-frontend-e-concorrenza)
22. [Job, cache e manutenzione dei provider](#22-job-cache-e-manutenzione-dei-provider)
23. [Sicurezza e riservatezza](#23-sicurezza-e-riservatezza)
24. [Errori, prestazioni e operatività](#24-errori-prestazioni-e-operatività)
25. [Fixture numeriche e dati dimostrativi](#25-fixture-numeriche-e-dati-dimostrativi)
26. [Criteri di accettazione e verifiche](#26-criteri-di-accettazione-e-verifiche)
27. [Roadmap di implementazione](#27-roadmap-di-implementazione)
28. [Decisioni aperte e consegna finale](#28-decisioni-aperte-e-consegna-finale)
29. [Fonti consultate](#29-fonti-consultate)
30. [Glossario](#30-glossario)

---

## 1. Istruzioni per chi implementa

### 1.1 Come usare questa specifica

Leggere il documento completo prima di scegliere il modello dei dati o sviluppare il motore dei prezzi. Le schermate dipendono da regole economiche e di provenienza che devono esistere anche nelle API.

Se è già disponibile un repository, leggere prima le sue istruzioni, i manifest, la struttura e i componenti esistenti. I percorsi proposti in questo documento sono una struttura per un progetto nuovo, non descrivono file già presenti.

La richiesta confermata è **React**. La proposta tecnica è React con TypeScript e Vite; React Native non rientra nel progetto. Next.js non è un requisito e la proposta precedente che lo indicava viene sostituita da questa architettura di riferimento.

La prima implementazione deve completare un flusso reale: trovare una ricetta, adattarne le quantità, confrontarle con la dispensa, calcolare la spesa per confezioni e generare una lista. La sola home con schede statiche non costituisce un prodotto completato.

### 1.2 Convenzioni

- **DEVE:** requisito necessario per considerare completa la funzione nel rilascio indicato.
- **DEFAULT:** decisione proposta per procedere senza chiedere scelte tecniche minute; modificabile esplicitamente.
- **R1:** prima versione completa del nucleo; include uso individuale e in gruppo.
- **R2:** funzionalità previste e specificate, da sviluppare dopo il nucleo.
- **Gate esterno:** requisito dipendente da una fonte, un accesso o un permesso ancora da verificare.
- **DEMO:** dati sintetici dichiarati, utilizzabili per sviluppo e prova, mai presentati come rilevazioni commerciali.

I requisiti funzionali sono identificati da `FR-xx`; i criteri di verifica da `AC-xx`. I numeri e i limiti indicati come default sono decisioni progettuali, non risultati di ricerche sugli utenti.

### 1.3 Regole di implementazione essenziali

Il calcolo economico DEVE essere deterministico. Un LLM non decide prezzi, quantità acquistate, disponibilità o rispetto del budget.

Un dato assente resta assente. Non assegnare prezzo zero, difficoltà facile, durata breve, assenza di allergeni o autorizzazione di riutilizzo perché un campo non è disponibile.

Non sostituire senza segnalarlo una fonte reale con mock. Ogni schermata e risposta economica DEVE permettere di distinguere demo, inserimento manuale, rilevazione di un provider e stima generica.

Il requisito di importare ricette rimane nel progetto anche quando una singola fonte non è attivabile. Devono esistere ricette proprie, inserimento manuale e adapter per fonti utilizzabili.

Non ampliare R1 con pagamenti, ordini automatici, social network, microservizi, modelli addestrati o infrastruttura distribuita senza una nuova esigenza concreta.

## 2. Requisiti confermati e decisioni progettuali

### 2.1 Ciò che ha richiesto la proprietaria

| ID | Requisito confermato |
|---|---|
| FR-01 | Il nome del sito è **Boh, fame.** |
| FR-02 | È un sito web responsive utilizzabile da browser, senza obbligo di installazione, realizzato in React. |
| FR-03 | Deve aiutare a scegliere cosa cucinare da soli, in coppia o con amici. |
| FR-04 | Deve permettere di importare un insieme di ricette; GialloZafferano è una fonte desiderata, non esclusiva. |
| FR-05 | Deve proporre ricette e mostrare ingredienti, quantità e costo indicativo. |
| FR-06 | Deve consentire la scelta di un negozio vicino e collegare il calcolo ai prezzi disponibili per quel contesto. |
| FR-07 | Deve filtrare per difficoltà, categoria e occasione: ricette facili o elaborate, dolci, primi, secondi, Natale e temi analoghi. |
| FR-08 | Deve suggerire ricette entro una spesa massima scelta dall'utente. |
| FR-09 | Deve partire dagli ingredienti già disponibili e proporre piatti che richiedano pochi ingredienti aggiuntivi. |
| FR-10 | La specifica deve essere completa e trasferibile a un'altra AI che curerà l'implementazione. |

### 2.2 Default proposti per rendere il progetto concreto

| Decisione | Default e motivazione |
|---|---|
| Mercato iniziale | Italia; interfaccia italiana; euro; unità metriche. |
| Numero di persone | Precompilato a 2; modificabile da 1 a 12. Il numero di telefoni non determina le porzioni. |
| Significato del budget | **Spesa per comprare ciò che manca**, in confezioni intere; altre basi selezionabili. |
| Accesso | Funzioni principali senza account; sessione ospite per conservare i dati sul backend. |
| Persistenza | PostgreSQL autorevole anche per ospiti; browser per preferenze di interfaccia e bozze. |
| Uso in gruppo | Stanze tramite link, votazioni e scelta finale dell'host; comprese nella R1 completa. |
| Prezzi iniziali | Un provider realmente qualificato più inserimento manuale; provider demo separato. |
| Ricette iniziali | Piccolo catalogo curato di contenuti utilizzabili; obiettivo iniziale 30–50 ricette revisionate, non scraping massivo. |
| Stile | Viola, fondo scuro, accenti caldi, ironia leggera; modalità chiara disponibile. |
| Architettura | React + TypeScript + Vite; API TypeScript; un database; monolite modulare. |
| Ricerca | Filtri e ordinamento spiegabili; AI facoltativa in R2. |
| Localizzazione | Comune/CAP o negozio scelto manualmente; geolocalizzazione solo su azione esplicita. |

Queste sono raccomandazioni operative. La scelta del colore, la presenza di stanze e il backend proposto derivano dal concept discusso e dalla progettazione, non da una richiesta della proprietaria di usare ogni singola libreria citata.

### 2.3 Esito atteso

L'utente deve poter arrivare da “non so cosa mangiare” a una scelta concreta con una lista della spesa comprensibile. Una proposta utile spiega: “per 2 persone, pronta in 25 minuti, ti manca un ingrediente, spesa stimata 3,40 € nel contesto selezionato”.

Questa frase può essere mostrata solo se ogni dato è supportato. Se il prezzo non è valutabile, il resto della proposta rimane utilizzabile con “costo da completare”.

Il successo del prodotto si misura con scelte effettuate, liste generate e riduzione delle ricerche senza esito. Eventuali metriche di utilizzo devono essere aggregate e prive di ingredienti privati, restrizioni personali o coordinate precise.

## 3. Ambito e rilasci

| Area | R1 | R2 |
|---|---|---|
| Catalogo | Ricerca, dettaglio, categorie, difficoltà, tempi, occasioni, porzioni | Raccolte pubbliche curate più ampie |
| Importazione | Ricetta manuale, singolo URL supportato, batch fino a 20 URL, revisione | Connettori aggiuntivi; import da file più sofisticati |
| Fonti | Adapter configurabili; provenienza e permessi; GialloZafferano soggetto a gate | Accordi e ulteriori fonti |
| Suggerimenti | Sorprendimi, dispensa, budget, zero sbatti, cucina elaborata | Personalizzazione avanzata e linguaggio naturale |
| Dispensa | Più dispense private, quantità, presenza ignota, conferme di sufficienza | Dispense condivise persistenti, barcode e foto |
| Prezzi | Un contesto alla volta; confezioni intere; prezzo manuale; fonte reale qualificata | Confronto di più negozi e ottimizzazione più ampia |
| Liste | Più ricette aggregate, righe manuali, spunte, condivisione nella stanza | Collaborazione persistente tra account |
| Gruppi | Invito, vincoli aggregati, round, sì/forse/no, scelta finale | Cronologia di gruppi ricorrenti |
| Cucina | Passaggi autorizzati, timer, avanzamento, conferma consumo | Pianificazione parallela di un menu |
| Salvataggi | Preferiti e storico per sessione ospite, esportazione personale | Account e sincronizzazione tra dispositivi |
| Amministrazione | Comandi operatore, revisioni, controllo provider, audit | Pannello amministrativo completo |
| AI | Non necessaria al funzionamento | Ricerca naturale, proposte di normalizzazione e foto, sempre confermate |
| Menu | Lista aggregata da ricette scelte manualmente | Composizione automatica di più portate entro budget |

### 3.1 Tre stati distinti del progetto

**Prototipo DEMO:** tutte le interazioni principali possono essere provate con dati sintetici. Il banner demo è visibile e i prezzi non vengono descritti come reali.

**R1 utilizzabile con prezzi manuali:** ricette, dispense, ricerca, gruppi e liste funzionano; l'utente può inserire prezzi con confezione, negozio e data. Il recupero automatico non è dichiarato completato.

**R1 con integrazione prezzi:** almeno un adapter supera il gate operativo e rende utilizzabili prezzi contestualizzati. La copertura effettiva resta dichiarata; non si promettono tutti i supermercati italiani.

La disponibilità di una fonte esterna non deve bloccare lo sviluppo delle altre aree, ma il requisito del recupero automatico dei prezzi non può essere segnato “fatto” solo perché esistono mock.

### 3.2 Fuori ambito

R1 non effettua ordini, pagamenti, prenotazioni di consegne o accesso agli account dei supermercati. Non prescrive diete, non calcola terapie o obiettivi nutrizionali e non certifica l'assenza di contaminazioni alimentari. Non include pubblicità, recensioni social pubbliche, feed, chat tra utenti, un'app nativa o notifiche push.

Il sito deve essere pienamente utilizzabile senza manifest installabile, service worker o inviti ad aggiungerlo alla schermata Home. Questi elementi non sono necessari al progetto.

## 4. Esperienza principale e navigazione

### 4.1 Apertura del sito

La home presenta **“Hai fame. Non hai idee.”** e un'azione principale **“Troviamo qualcosa”**. Le scorciatoie sono preset della stessa ricerca:

| Etichetta | Comportamento |
|---|---|
| Boh, scegli tu | Tre proposte compatibili e rimescolamento controllato |
| Ho solo questo | Apertura della dispensa e limite agli ingredienti mancanti |
| Ho un budget | Importo massimo, base economica e persone |
| Zero sbatti | Difficoltà bassa e tempo breve |
| Ho voglia di… | Catalogo, categorie e occasioni |
| Decidiamo insieme | Creazione o ingresso in una stanza |

“Oggi facciamo gli chef” è un preset nel catalogo; “Occasioni speciali” è una raccolta di filtri. Non servono motori di ricerca diversi per ciascun pulsante.

### 4.2 Contesto della ricerca

Una barra sintetica mostra persone, tempo massimo, dispensa attiva, negozio/canale e budget. Non obbligare a compilare tutti i campi per ricevere idee.

Le informazioni devono essere richieste quando servono. Senza negozio si possono cercare ricette; per applicare un budget basato su prezzi locali si chiede un contesto o si dichiara che la valutazione economica non è disponibile.

I filtri combinabili devono rimanere attivi navigando avanti e indietro. Ripristinare gli ultimi filtri generici è consentito; restrizioni personali non vanno inserite in URL condivisibili.

### 4.3 Percorsi principali

**Da sola o in coppia.** Home → persone e vincoli essenziali → tre proposte o catalogo → ricetta → conferma dispensa → preventivo → lista → cucina.

**Svuota frigo.** Aggiungi ingredienti → indica quantità o “ce l'ho” → scegli quanti ingredienti nuovi accettare → proposte con mancanti espliciti → conferma le quantità incerte → preventivo.

**Budget.** Scegli massimo totale o a persona → scegli negozio e canale → applica filtri → risultati economicamente valutabili → eventuali alternative con costo incompleto in un blocco separato.

**Gruppo.** Crea stanza → condividi link/QR → ogni partecipante imposta i propri vincoli → host avvia il round → voti → risultato → host conferma → lista condivisa.

**Importazione.** Incolla uno o più URL oppure inserisci una ricetta → anteprima della fonte supportata → estrazione → revisione dei campi ambigui → salvataggio privato → eventuale pubblicazione solo tramite procedura operatore e permessi.

### 4.4 Navigazione

Su mobile: tutte le pagine dal «Menu» nella barra in alto, senza barra inferiore (scelta della proprietaria, 28/12/2026: `docs/decisions.md`, «Via la barra in basso dal telefono»). Su desktop: navigazione superiore o laterale coerente. L'azione principale non deve essere coperta da una barra su schermi piccoli.

| Route proposta | Scopo |
|---|---|
| `/` | Home e ripresa del contesto |
| `/ricette` | Catalogo e filtri |
| `/ricette/:recipeId/:slug` | Dettaglio; l'ID è autorevole, lo slug è descrittivo |
| `/scegli` | Tre proposte e rimescolamento |
| `/dispense` | Elenco delle dispense personali |
| `/dispense/:pantryId` | Gestione ingredienti e quantità |
| `/negozi` | Scelta del contesto di prezzo |
| `/importa` | Inserimento manuale e URL |
| `/importazioni/:jobId` | Stato del batch e revisione |
| `/liste`, `/liste/:listId` | Liste e dettagli |
| `/gruppi`, `/gruppi/:roomId` | Stanze |
| `/invito/:roomId#token=...` | Invito; token rimosso dopo l'ingresso |
| `/preferiti`, `/storico` | Salvataggi personali |
| `/cucina/:recipeId` | Passaggi e timer |
| `/impostazioni` | Preferenze, esportazione e cancellazione |
| `/privacy` | Informazioni sul trattamento (la pagina `/fonti` è stata tolta il 23/12/2026: `docs/decisions.md`, «Via la pagina Fonti») |

Le route private devono richiedere autorizzazione lato API anche se il client nasconde i collegamenti.

## 5. Schermate e componenti

### 5.1 Catalogo

Desktop: filtri in colonna laterale e griglia di risultati. Mobile: filtri in un pannello accessibile con riepilogo e pulsante **“Mostra risultati”**.

Ricerca testuale con debounce di 300 ms; richiesta annullata quando una ricerca successiva la sostituisce. Paginazione a cursore, 24 elementi per pagina, pulsante “Carica altre”. Conservare posizione e contesto tornando dal dettaglio.

Ogni scheda mostra titolo, immagine utilizzabile o segnaposto, categoria, tempo totale, difficoltà, porzioni target, ragione della proposta e stato del costo. Il costo principale è la spesa mancante, se calcolabile; la metrica deve essere etichettata.

Mostrare separatamente “1 ingrediente da comprare” e “2 quantità da confermare”. Un semplice numero di ingredienti presenti non deve mascherare insufficienza delle quantità.

### 5.2 Tre proposte

Mostrare al massimo tre schede principali, con azioni **“Questa”**, **“Altre idee”** e **“Cambia filtri”**. Il rimescolamento mantiene i vincoli. Se i candidati sono meno di tre, visualizzare quelli disponibili.

Le spiegazioni sono generate dai dati: “hai già 4 ingredienti su 5”, “25 minuti totali”, “rientra nel budget stimato”. Non usare frasi di compatibilità generiche prodotte da un modello.

### 5.3 Dettaglio ricetta

Ordine dei contenuti: titolo/fonte → metadati → porzioni → ingredienti → riepilogo economico → passaggi → azioni. Su mobile il dettaglio del prezzo può essere espanso, ma il totale e le incertezze principali restano visibili.

Elementi necessari:

- Fonte, autore quando disponibile, link originale e stato dei contenuti riproducibili.
- Tempo attivo, cottura, riposo e totale come campi distinti quando conosciuti.
- Quantità originali e adattate, con accesso al testo importato.
- Sezioni degli ingredienti e alternative selezionate.
- Stato di ogni riga: disponibile, parziale, da comprare, da confermare, opzionale.
- Prodotto associato, confezione, unità di vendita, numero di confezioni, prezzo e rilevazione.
- Costo consumato, spesa da zero, spesa mancante e loro eventuale incompletezza.
- Ingredienti esclusi dal calcolo e motivazione.
- Azioni per preferiti, lista, cucina, sostituzione esplicita e segnalazione di un dato errato.

I pulsanti per cucina e istruzioni complete devono rispettare i permessi della fonte. Per una ricetta di cui è disponibile soltanto il riferimento, offrire il link originale senza ricostruire passaggi copiati.

### 5.4 Selettore negozio

Ricerca per comune/CAP o nome, elenco di contesti realmente supportati, distanza solo se calcolabile, canale e servizio. Mostrare chiaramente “negozio fisico”, “catalogo online per questa area”, “ritiro” o “consegna”.

Uno store presente nell'elenco può avere copertura prezzi zero. Mostrare “nessun prezzo disponibile” e non “disponibile” in senso commerciale. Un negozio inserito manualmente appartiene all'utente finché non viene qualificato come fonte pubblica.

### 5.5 Preventivo

Riepilogo compatto più tabella espandibile. Mostrare **“Stimato il…”**, fonte/negozio/canale, copertura e condizioni promozionali. L'azione **“Aggiorna stima”** produce un nuovo preventivo, senza riscrivere quello precedente.

Se la stima cambia dopo un aggiornamento, mostrare il delta e la causa. Il pulsante “Crea lista” deve richiedere conferma delle quantità irrisolte o creare righe esplicitamente da completare.

### 5.6 Stati comuni

Ogni pagina che legge dati prevede caricamento, assenza di contenuti, errore recuperabile e stato non autorizzato. Gli errori conservano gli input già inseriti.

Esempi di testi:

| Stato | Testo proposto |
|---|---|
| Nessun risultato | “Con questi filtri non abbiamo trovato ricette. Puoi aumentare tempo, budget o ingredienti extra.” |
| Nessun prezzo | “Possiamo suggerirti il piatto. Per il costo mancano ancora dei prezzi.” |
| Quantità ignota | “Hai questo ingrediente, ma non sappiamo se basta.” |
| Fonte non supportata | “Questo sito non è ancora importabile. Puoi salvare il link o inserire una tua ricetta.” |
| Provider fermo | “L'ultimo aggiornamento non è riuscito. Qui trovi la data dei prezzi disponibili.” |
| Sessione ospite | “I tuoi dati sono salvati sul servizio e accessibili da questo browser. Se cancelli i cookie, potresti perdere l'accesso.” |
| Stanza scaduta | “Questa stanza è terminata. Puoi crearne una nuova.” |

Non inserire testi tecnici come “SSRF”, “ORM” o “normalizzazione fallita” nel percorso normale: tradurli in una causa e in un'azione comprensibile.

## 6. Identità visiva e accessibilità

### 6.1 Direzione visiva

Nome esposto: **Boh, fame.** Wordmark possibile in minuscolo: **boh, fame.** Slogan proposto: **“Il difficile non è cucinare. È decidere cosa.”**

| Token | Valore iniziale | Uso |
|---|---|---|
| `--bg` | `#19171F` | Fondo scuro |
| `--surface` | `#25212D` | Schede |
| `--surface-raised` | `#302A3A` | Pannelli e dialoghi |
| `--primary` | `#B99AF5` | Azioni principali |
| `--accent` | `#FFAD80` | Accenti e occasioni |
| `--success` | `#B9D7AC` | Stati positivi |
| `--text` | `#F5F0E8` | Testo principale |
| `--text-muted` | `#C7BFCE` | Testo secondario |

La palette è una proposta da verificare con contrasto reale per ogni abbinamento. Non basta che i colori siano gradevoli. Per tema chiaro invertire il sistema semantico, senza usare gli stessi fondi.

Usare fotografie solo quando i diritti lo consentono; altrimenti illustrazioni neutre o segnaposto per categoria. Nessuna immagine di piatto generata va presentata come foto fedele di una ricetta importata.

Font iniziale: stack di sistema, senza dipendenza obbligatoria da un servizio esterno. Layout a griglia, spaziature 4/8/12/16/24/32 px, raggi 12–20 px. Evitare grandi animazioni decorative che rallentano la scelta.

### 6.2 Requisiti di accessibilità

Obiettivo di progetto: WCAG 2.2 livello AA, da verificare; la documentazione W3C definisce criteri verificabili per contenuti web [S12].

Uso completo da tastiera; focus visibile; dialoghi con focus gestito; etichette per i controlli; messaggi di errore associati al campo. Colore sempre accompagnato da testo o icona significativa.

Le azioni di voto devono avere pulsanti espliciti: lo swipe può essere aggiunto, ma non essere l'unica interazione. Slider di budget sempre affiancato a input numerico. Target tattili principali di almeno 44 × 44 CSS px come scelta di usabilità.

Supportare zoom al 200%, larghezze da 320 px e riduzione delle animazioni. Prezzi aggiornati e risultati di voto devono essere annunciati con moderazione alle tecnologie assistive, evitando notifiche continue a ogni polling.

Test manuale di home, filtri, ricetta, lista e stanza con tastiera e almeno uno screen reader. Le verifiche automatiche non sostituiscono questi percorsi.


## 7. Catalogo e struttura delle ricette

### 7.1 Requisiti del catalogo — FR-11

Ogni ricetta ha un ID stabile, una o più revisioni e una visibilità: pubblica curata, privata del proprietario o condivisa esclusivamente in una stanza autorizzata. Un'importazione di un ospite è privata per default.

I preferiti puntano all'identità della ricetta. Preventivi, liste e votazioni puntano anche alla revisione esatta, per rendere interpretabili quantità e risultati nel tempo.

Una ricetta può essere consultabile ma non ancora utilizzabile per il budget: titolo e ingredienti leggibili non implicano che resa, quantità e prodotti siano risolti.

### 7.2 Campi

| Gruppo | Campi e semantica |
|---|---|
| Identità | ID, titolo, slug, descrizione breve opzionale, autore, lingua |
| Provenienza | Tipo fonte, URL canonico, ID esterno, data importazione, revisione dell'adapter, riferimento ai permessi |
| Resa | Valore originale, tipo `servings / pieces / weight / unknown`, valore normalizzato quando affidabile |
| Tempi | Preparazione, cottura, riposo, attivo, totale; nullable e distinti |
| Difficoltà | `very_easy / easy / medium / hard / unknown`; origine del valore |
| Tassonomia | Categorie, cucina, occasioni, stagioni, tecniche, attrezzature |
| Ingredienti | Righe originali, gruppi/sezioni, quantità, unità, ingrediente canonico, attributi, opzionalità |
| Procedimento | Sezioni e passi ordinati, testo autorizzato, eventuali timer espliciti |
| Media | URL o asset, autore/licenza, alt text; assenza ammessa |
| Informazioni alimentari | Tag dichiarati dalla fonte, controlli sugli ingredienti, informazioni sconosciute |
| Stato | `draft / needs_review / ready / archived` |
| Qualità | Campi mancanti, ambiguità, conferme umane e capacità disponibili |
| Diritti | Permessi per memorizzazione, pubblicazione, immagini, istruzioni e invio a AI |

Le capacità derivate sono, per esempio, `canScaleServings`, `canEstimateCost`, `canShowInstructions`. Non memorizzarle come verità indipendenti dalle regole che le determinano.

### 7.3 Tassonomia iniziale

Categorie: antipasti, primi, secondi, contorni, piatti unici, dolci, colazioni/merende, aperitivi e snack. Una ricetta può appartenere a più categorie.

Occasioni: tutti i giorni, cena in coppia, amici, Natale, Capodanno, Pasqua, Halloween, San Valentino, compleanno e picnic. Il tag “Natale” non determina da solo una data di disponibilità.

Attributi utili: vegetariano, vegano, senza cottura, preparabile in anticipo, una pentola, forno, fornelli, microonde, friggitrice ad aria, frullatore. Non attribuire tag alimentari o tecnici senza evidenza o revisione.

La difficoltà non si ricava dalla durata: una lievitazione lunga può richiedere poco lavoro; una preparazione breve può essere difficile.

### 7.4 Resa e porzioni

Se una ricetta serve `s0` persone e l'utente ne seleziona `s`, il fattore base è `k = s / s0`. Le quantità scalabili vengono moltiplicate per `k`.

Per “12 biscotti” si mantiene la resa in pezzi. Non convertirla in “12 persone”. Per usare un budget a persona occorre che l'utente definisca la relazione pezzi/porzioni o che la fonte la fornisca.

Ogni riga può dichiarare:

| Strategia | Comportamento |
|---|---|
| `linear` | Quantità proporzionale; default per ingredienti misurabili |
| `fixed` | Quantità fissa motivata e visibile |
| `to_taste` | Quantità non determinata; richiede gestione esplicita |
| `manual` | Ridimensionamento da confermare |

Per pezzi indivisibili o difficili da frazionare, mostrare la quantità teorica e proporre un arrotondamento esplicito. “1,5 uova → usa 2 uova” è una scelta dell'utente che aggiorna preventivo e lista; non una correzione invisibile.

Non moltiplicare tempi, temperatura, diametro della teglia o passaggi per il rapporto delle porzioni. Se cambiare resa richiede attrezzature o procedimenti differenti, mostrare una nota e lasciare la ricetta originale consultabile.

Quantità citate nel testo dei passaggi non devono essere sostituite con una semplice regex. Possono essere adattate solo se collegate a riferimenti strutturati agli ingredienti; altrimenti specificare che il testo mantiene le quantità originali.

### 7.5 Tempi incompleti

`totalMinutes` è un valore autonomo. Se la fonte lo dichiara, conservarlo. Se manca, derivarlo solo quando è noto che le durate sono additive e senza sovrapposizioni; registrare che è derivato. Non sommare automaticamente cottura e preparazione quando possono procedere in parallelo.

Con un filtro rigido “massimo 30 minuti”, una ricetta senza tempo totale affidabile non passa il filtro. Può apparire in una sezione facoltativa “tempo da verificare”.

## 8. Importazione e gestione delle fonti

### 8.1 Modalità — FR-12

R1 supporta:

1. Creazione manuale di ricette proprie.
2. Importazione da un singolo URL di un dominio abilitato.
3. Batch di massimo 20 URL, uno per riga, con risultati indipendenti.
4. Import di un file JSON conforme allo schema interno documentato, massimo 100 ricette e 5 MB.
5. Salvataggio di un riferimento esterno come semplice segnalibro, senza recuperare automaticamente contenuti non abilitati.

La modalità file è un formato di interoperabilità, non un esecutore di script o di HTML. Un batch con alcuni errori deve conservare i successi e permettere di riprovare solo gli elementi falliti.

### 8.2 Evidenza sulle fonti

Schema.org documenta `Recipe` con ingredienti, istruzioni e metadati; Google fornisce esempi JSON-LD con passi, sezioni, resa e durate. I campi possono essere assenti o rappresentati in modi diversi [S01], [S02].

Le condizioni GialloZafferano consultate contengono limiti alla riproduzione/pubblicazione e una clausola sull'estrazione per alimentare sistemi AI. Di conseguenza il connettore è **richiesto ma da qualificare**, non già autorizzato o operativo [S03].

La documentazione tecnica di un formato non costituisce un'autorizzazione al riutilizzo. Un dataset di terzi che contiene materiale derivato da un sito non risolve automaticamente i diritti sui contenuti originari.

### 8.3 Registro delle fonti

Ogni provider di ricette deve avere:

| Campo | Funzione |
|---|---|
| `id`, `name`, `allowedHosts` | Identificazione e perimetro di rete |
| `status` | `disabled / evaluating / enabled / degraded` |
| `fetchAllowed` | Possibilità di recuperare contenuti |
| `storePrivateAllowed` | Possibilità di conservarli privatamente |
| `publishMetadataAllowed` | Possibilità di pubblicare metadati |
| `publishInstructionsAllowed` | Possibilità di pubblicare i passaggi |
| `publishImagesAllowed` | Possibilità di usare le immagini |
| `sendToAIAllowed` | Possibilità di inviare contenuti a un modello |
| `rightsReference`, `reviewedAt` | Evidenza e data della verifica |
| `parserVersion` | Riproducibilità tecnica |
| `rateLimit`, `timeout`, `maxResponseBytes` | Limiti dell'adapter |

Le autorizzazioni non sono un unico booleano. Il modello deve ammettere, per esempio, metadati pubblicabili e immagini non riproducibili.

Default per una fonte non verificata: recupero automatico disabilitato. La UI spiega l'alternativa senza richiedere all'utente di risolvere la questione per poter usare il resto del sito.

### 8.4 Pipeline

**Validazione URL → verifica provider e permessi → recupero → estrazione → parsing → normalizzazione → bozza → revisione → salvataggio.**

Priorità di estrazione:

1. JSON-LD `Recipe`, includendo oggetto singolo, array, `@graph` e più valori in `@type`.
2. Altri dati strutturati supportati dall'adapter.
3. Selettori HTML specifici e testati per quel sito.
4. Revisione manuale; niente tentativi di ricostruire a caso una ricetta.

Se una pagina contiene più ricette, mostrare una scelta oppure produrre più bozze riconoscibili. Non prendere automaticamente la prima ricetta suggerita in una sidebar.

`HowToStep` e `HowToSection` devono mantenere ordine e raggruppamento. Decodificare entità HTML e trasformare i contenuti in testo/strutture consentite. JSON-LD viene letto come dati e mai eseguito.

Per ogni campo normalizzato conservare valore originale, valore derivato, metodo e stato `confirmed / inferred / unresolved`. Una probabilità numerica non sostituisce la revisione se l'ambiguità modifica costi o vincoli obbligatori.

### 8.5 Revisione

La schermata di revisione evidenzia resa, ingredienti non riconosciuti, unità ignote, quantità mancanti, alternative, difficoltà e tempi. L'utente può salvare una bozza incompleta; solo le capacità supportate vengono abilitate.

La pubblicazione nel catalogo comune è un'azione operatore separata. Il salvataggio privato non deve diventare pubblicazione per effetto di una preferenza del client.

Un aggiornamento della fonte crea una nuova revisione. Non sovrascrivere una ricetta utilizzata da un preventivo o modificata dall'utente.

### 8.6 Duplicati e annullamento

Deduplicare per provider, URL canonico e ambito proprietario. Rimuovere parametri di tracking noti senza eliminare query significative per l'identità della ricetta.

Per import ripetuto: “già presente”, “contenuto aggiornato da revisionare” o “copia richiesta”. Titoli simili tra fonti sono solo suggerimenti di duplicato.

L'annullamento ferma gli elementi ancora in attesa; gli elementi già completati rimangono nel riepilogo. Un retry usa la stessa chiave di idempotenza quando ripete la medesima operazione.

### 8.7 Errori specifici

`UNSUPPORTED_SOURCE`, `SOURCE_DISABLED`, `FETCH_BLOCKED`, `FETCH_TIMEOUT`, `RECIPE_NOT_FOUND`, `MULTIPLE_RECIPES`, `PARSE_ERROR`, `NEEDS_REVIEW` e `ALREADY_IMPORTED` devono essere distinguibili.

Un CAPTCHA, un login necessario, un accesso negato o un cambio della policy non attivano aggiramenti automatici. Il provider passa a stato opportuno, mentre import manuale e catalogo continuano a funzionare.

## 9. Normalizzazione degli ingredienti

### 9.1 Tre entità diverse — FR-13

**Ingrediente della ricetta:** “250 g di pomodorini datterini”.  
**Ingrediente canonico:** pomodoro datterino fresco.  
**Prodotto commerciale:** una specifica confezione, venduta da un determinato catalogo.

La relazione fra questi livelli deve essere esplicita. Un ingrediente non coincide con un barcode e un nome simile non prova la compatibilità.

### 9.2 Struttura di una riga

| Campo | Esempio |
|---|---|
| `rawText` | “250 g di pomodorini datterini, lavati” |
| `ingredientId` | ID del canonico |
| `quantityMin`, `quantityMax` | `250`, `250` |
| `unit` | `g` |
| `normalizedQuantity` | `250` |
| `dimension` | `mass` |
| `preparationNote` | “lavati” |
| `requiredAttributes` | fresco, varietà datterino |
| `section` | “sugo” |
| `optional` | `false` |
| `alternativeGroupId` | assente |
| `resolutionStatus` | `confirmed` |

Il parser iniziale deve gestire virgola decimale italiana, numeri frazionari, mezzi/quarti Unicode, intervalli, quantità senza unità, “q.b.” e plurali frequenti.

“Una confezione” senza dimensione non è un'unità economica sufficiente. “Una bustina di lievito da 16 g” può invece essere risolta in 16 g con la confezione originale conservata.

### 9.3 Unità e conversioni

Unità base: grammi, millilitri e pezzi. Unità visualizzabili: kg, g, mg, l, cl, ml, pezzi e unità culinarie solo se supportate da una conversione registrata.

Massa e volume non sono intercambiabili. Il peso di un pezzo, la densità di un ingrediente e la resa tra crudo e cotto richiedono dati specifici e provenienza.

Separare peso netto, peso sgocciolato e parte utilizzabile. Un barattolo da 400 g con 240 g sgocciolati copre 240 g di fabbisogno quando la ricetta richiede il prodotto sgocciolato.

Non associare automaticamente ceci secchi a ceci cotti, panna da montare a panna da cucina o latte a bevanda vegetale. Le alternative ammesse devono essere definite e selezionate.

### 9.4 Intervalli e quantità non definite

Per “200–250 g” usare il limite superiore come default prudente per la spesa, segnalandolo. Il costo consumato rimane un intervallo o una stima basata sulla quantità scelta.

“Q.b.” non vale zero. Possibili risoluzioni:

- Quantità inserita dall'utente.
- Quantità standard specifica della ricetta, approvata editorialmente e dichiarata come assunzione.
- Conferma “ne ho abbastanza” per questa preparazione.
- Conferma “una confezione è sufficiente” per l'acquisto, senza inventare il costo consumato.
- Riga irrisolta, con preventivo parziale.

È possibile avere una spesa di acquisto completa e un costo consumato incompleto: le coperture delle metriche sono indipendenti.

### 9.5 Alternative e opzionali

“Latte oppure bevanda vegetale” è un gruppo di scelta: uno dei rami viene selezionato. Il sistema non somma entrambe le alternative.

Gli opzionali sono esclusi dal calcolo fino all'attivazione esplicita. Ingredienti strutturalmente necessari non possono essere marcati opzionali solo per far rientrare il budget.

Le sostituzioni devono ricalcolare quantità, attributi, vincoli e costo. Una sostituzione suggerita non modifica la ricetta originale: produce una variante della preparazione.

### 9.6 Associazione ai prodotti

Ordine di matching:

1. Identità e attributi canonici.
2. Dimensione misurabile e quantità utilizzabile.
3. Vincoli alimentari e caratteristiche obbligatorie.
4. Disponibilità nota e contesto di vendita.
5. Preferenze non obbligatorie.
6. Esborso per coprire la quantità richiesta.

R1 usa regole, sinonimi revisionati e abbinamenti confermati. Fuzzy matching può suggerire candidati, ma non approvare da solo un abbinamento che cambia il significato della ricetta.

Un abbinamento scelto dall'utente può essere riutilizzato nel suo ambito; non deve modificare automaticamente la mappatura pubblica.

### 9.7 Restrizioni alimentari

Separare ingredienti sgraditi, esclusioni obbligatorie, preferenze di dieta e informazioni sugli allergeni. Ogni vincolo deve indicare se è rigido o solo preferenziale.

In presenza di un'esclusione rigida, ricette con ingredienti ambigui che potrebbero violarla non vengono etichettate compatibili. Gli ingredienti composti devono essere considerati con le informazioni disponibili sul prodotto, non solo con il titolo commerciale.

L'interfaccia parla di “compatibile con i filtri in base ai dati disponibili”. Non presenta un filtro come certificazione medica o garanzia sull'ambiente di preparazione. Nessun aggiornamento o suggerimento deve disattivare un vincolo rigido senza azione esplicita.

## 10. Dispense e ingredienti disponibili

### 10.1 Gestione — FR-14

Ogni ospite può creare più dispense, per esempio “Casa”, “Da Tommi” o “Casa condivisa”; i nomi sono esempi, non valori obbligatori. Una sola dispensa è attiva nella ricerca individuale. L'utente può cambiarla in ogni momento.

R1 non unisce automaticamente scorte di case diverse: trovarle in due dispense non significa averle entrambe a disposizione per cucinare.

Ogni elemento conserva ingrediente, eventuale prodotto, quantità/unità, stato della quantità, data di modifica e scadenza facoltativa. Sono possibili più lotti dello stesso ingrediente.

### 10.2 Stati delle scorte

| Stato | Significato per il calcolo |
|---|---|
| Quantità nota | Sottrazione numerica fino al fabbisogno |
| Presente, quantità ignota | Presenza qualitativa; nessuna copertura quantitativa garantita |
| Sufficiente per questa preparazione | Conferma riferita al fabbisogno e alla versione del piano |
| Assente o quantità zero | Nessuna copertura |
| Da verificare per scadenza | Escluso dalla disponibilità automatica finché l'utente non aggiorna lo stato |

La conferma di sufficienza registra il fabbisogno coperto. Se aumentano persone o ricette oltre quel fabbisogno, la conferma non si estende automaticamente. Per più ricette deve riguardare la quantità aggregata.

Un lotto con scadenza indicata dall'utente già trascorsa non viene suggerito come alimento certamente utilizzabile. Il sito non formula un giudizio di sicurezza alimentare e non lo elimina senza azione dell'utente.

### 10.3 Ingredienti di base

Offrire un'aggiunta rapida di sale, pepe, olio, acqua, farina e altri ingredienti comuni. Le selezioni partono disattivate. Il sito non presume gratuitamente la presenza di condimenti.

Acqua del rubinetto ed energia possono essere escluse dal prezzo degli alimenti con una regola dichiarata nel riepilogo. Acqua confezionata richiesta come prodotto rimane acquistabile. Questa esclusione non autorizza a trattare sale o olio come gratuiti.

### 10.4 Allocazione

Aggregare prima il fabbisogno della preparazione, unendo soltanto requisiti con ingrediente, dimensione e attributi equivalenti. Allocare prima i requisiti più restrittivi, poi quelli generici: il latte intero disponibile deve coprire prima il requisito “latte intero” e soltanto dopo “latte” se compatibile. A parità usare ID stabile.

Per ciascun requisito allocare i lotti compatibili senza usarli due volte, ordinando per scadenza nota più vicina e poi per data di inserimento. Registrare la capacità residua dopo ogni allocazione. Un lotto con attributi incompatibili non copre il fabbisogno. Questo algoritmo R1 è deterministico e non pretende di risolvere ogni ottimizzazione globale delle sostituzioni.

Per ogni requisito esporre quantità richiesta, utilizzabile, allocata, mancante e non determinabile. Una presenza parziale conta ancora come ingrediente da integrare.

R1 non prenota le scorte tra diverse liste: due piani aperti possono ipotizzare le stesse disponibilità. Il preventivo indica la versione della dispensa e prima del consumo viene verificata nuovamente.

### 10.5 Aggiornamenti

Aprire una ricetta, votarla o aggiungerla alla lista non modifica la dispensa.

L'azione **“Ho cucinato”** presenta un riepilogo delle quantità da scalare. L'utente può correggerle e confermare. L'aggiornamento è atomico e idempotente; non deve produrre quantità negative.

Le scorte con quantità ignota non vengono trasformate in numeri inventati dopo il consumo. Rimangono da verificare o vengono segnate assenti se l'utente lo indica.

L'azione **“Aggiungi gli acquisti alla dispensa”** è distinta dalle spunte della lista e richiede quantità effettive. In R1 l'host può aggiungere gli acquisti di una lista di gruppo alla propria dispensa solo dopo una conferma esplicita; nessuna scorta personale dei partecipanti viene cambiata.

### 10.6 Condivisione minima

La stanza può ricevere una copia selezionata delle disponibilità utili alla cena. Il partecipante sceglie cosa conferire; l'intera dispensa privata non viene esposta.

La copia ha una propria versione e non resta sincronizzata automaticamente con la dispensa originaria. Le dispense condivise persistenti appartengono a R2.


## 11. Negozi, prodotti e osservazioni di prezzo

### 11.1 Contesto del prezzo — FR-15

Un prezzo appartiene a un **contesto di vendita**, non soltanto a una catena.

Il contesto contiene provider, catena, punto vendita oppure area online, canale fisico/online, ritiro/consegna quando applicabile, valuta e condizioni commerciali rilevanti. Lo stesso prodotto può avere osservazioni diverse in contesti diversi.

Le FAQ Conad confermano che prezzi e promozioni possono cambiare tra punti vendita e che alcune offerte richiedono una carta fedeltà. Le condizioni Carrefour distinguono i prezzi online da quelli in negozio e descrivono prezzi indicativi per prodotti a peso variabile, minimi e costi di consegna [S06], [S07]. Queste pagine documentano regole commerciali; non dimostrano un'API disponibile per questo progetto.

### 11.2 Ricerca dei negozi

R1 mantiene un catalogo di contesti supportati, alimentato dagli adapter abilitati o da inserimenti operatore. Il selettore permette comune, CAP e nome; geolocalizzazione facoltativa per ordinare un elenco disponibile.

Non è obbligatorio introdurre una mappa. Se manca un servizio geografico qualificato, il selettore manuale soddisfa il primo rilascio senza inventare attività commerciali.

La scheda di un contesto mostra copertura dei prodotti rilevanti, ultima rilevazione e origine dei prezzi. Un negozio aggiunto manualmente può ricevere prezzi personali, ma non viene spacciato per integrazione ufficiale.

### 11.3 Modello del prodotto

Il prodotto commerciale contiene ID del provider, eventuale GTIN/barcode, nome, marca, categoria, attributi, quantità netta, quantità utilizzabile, dimensione, numero di pezzi se pertinente e unità di vendita.

Non confondere `pricePerKg` con prezzo della confezione. Per “2 × 125 g” registrare sia multipack sia 250 g totali utilizzabili, se appropriato. Un formato “circa 500 g” è a peso variabile, non una confezione certa da 500 g.

Disponibilità: `available / unavailable / unknown`. Un prezzo osservato non prova da solo lo stock attuale. Prodotti esplicitamente indisponibili non sono selezionabili automaticamente; disponibilità ignota è dichiarata.

### 11.4 Osservazione di prezzo

| Campo | Descrizione |
|---|---|
| `productId`, `contextId` | Prodotto e contesto esatto |
| `priceCents` | Prezzo della confezione/unità di vendita in centesimi |
| `currency` | EUR in R1 |
| `unitPrice` | Valore unitario, se fornito o derivato con dimensione nota |
| `observedAt` | Momento della rilevazione commerciale |
| `observedAtPrecision` | Istante o sola data |
| `fetchedAt` | Momento in cui Boh, fame. ha acquisito il dato |
| `validFrom`, `validUntil` | Validità dichiarata, quando presente |
| `sourceType` | `provider / manual / reference_estimate / demo` |
| `sourceUrl`, `providerId` | Provenienza |
| `promotion` | Condizioni strutturate |
| `availability` | Informazione di stock separata |
| `usableQuantity` | Quantità utilizzabile della confezione al momento della rilevazione |
| `evidenceReference` | Riferimento consentito a una prova; non scontrini personali pubblicati per default |

Le osservazioni sono immutabili. Correzioni o rilevazioni nuove creano nuovi record. Le viste correnti scelgono l'osservazione idonea senza perdere lo storico necessario ai preventivi conservati.

### 11.5 Open Prices

Open Prices documenta API, dati esportabili e un modello di rilevazioni; la sua documentazione indica autenticazione per alcuni endpoint e condizioni di riutilizzo dei dati. È un candidato per osservazioni di prezzo, non una garanzia di catalogo completo o di stock attuale nei negozi italiani [S04], [S05].

Prima di usarlo in produzione misurare la copertura per località e ingredienti target, verificare gli obblighi della licenza rispetto al riutilizzo concreto e controllare i campi realmente restituiti. Non affermare che le API siano già state testate da Boh, fame.

### 11.6 Inserimento manuale — FR-16

Il modulo manuale richiede prodotto o ingrediente, quantità della confezione, unità, prezzo, contesto e data osservata. Impedire prezzo negativo o confezione di quantità zero.

I prezzi inseriti dagli ospiti sono privati e utilizzabili nei loro preventivi. Possono essere condivisi in una stanza con una scelta esplicita, ma non contaminano il catalogo comune senza revisione.

Il prezzo manuale può essere sufficiente per un calcolo, ma resta etichettato **“Inserito da te”**. Una data futura non è ammessa salvo che sia una promozione con validità futura distinta dalla data di rilevazione.

### 11.7 Freschezza e aggiornamento

Default di prodotto per l'etichetta **“entro il budget stimato”**: osservazioni non più vecchie di 24 ore e offerte ancora valide. Il limite è configurabile per provider e va esposto nel dato; non è una garanzia del negozio.

Se è conosciuta solo la data della rilevazione, usare l'inizio di quel giorno nel fuso del contesto come limite conservativo per l'età; mantenere la precisione dichiarata.

`fetchedAt` non aggiorna artificialmente `observedAt`. Scaricare oggi un prezzo rilevato un mese fa non lo rende fresco.

Prezzi più vecchi possono restare visibili come riferimento, ma non soddisfano la modalità rigorosa. L'utente può confermare un prezzo controllato di nuovo, creando una nuova osservazione manuale.

### 11.8 Gate di attivazione di un adapter

Per dichiarare un provider “attivo” devono essere dimostrati:

- Accesso utilizzabile e condizioni di riutilizzo verificate per il caso concreto.
- Selezione ripetibile del negozio o dell'area e del canale.
- Identificazione stabile dei prodotti.
- Quantità e prezzo interpretabili senza ambiguità.
- Gestione di assenze, offerte, scadenze e indisponibilità.
- Aggiornamento idempotente e funzionamento in caso di guasto.
- Un campione di almeno 20 prodotti che copra confezioni, pezzi, peso variabile e condizioni promozionali effettivamente offerte dalla fonte.
- Confronto manuale tra dati importati e pagina/prova sorgente nel medesimo contesto.

Se una categoria di prodotto non esiste nel provider, documentare “non applicabile”; non creare dati per soddisfare il campione.

Le fonti che richiedono rendering JavaScript possono usare un adapter browser sul server solo dopo averne verificato la necessità e l'accesso. Non esiste un requisito di scraping “a ogni click”.

## 12. Motore dei costi e del budget

### 12.1 Le tre metriche — FR-17

| Nome API | Etichetta UI | Significato |
|---|---|---|
| `consumptionCost` | Valore degli ingredienti usati | Valore proporzionale delle quantità consumate, comprese quelle già possedute |
| `fullPurchaseCost` | Spesa partendo da zero | Acquisto di tutti i fabbisogni con confezioni/unità vendibili |
| `missingPurchaseCost` | Da spendere | Acquisto di ciò che manca dopo la dispensa |

Il valore degli ingredienti usati non è una ricostruzione di quanto l'utente li abbia pagati in passato. R1 lo valorizza ai prezzi di riferimento scelti per la spesa da zero, indicando questa convenzione.

Ogni metrica ha copertura e stato propri. Il sito non sostituisce una metrica mancante con un'altra senza cambiarne l'etichetta.

### 12.2 Ordine del calcolo

1. Fissare revisione delle ricette, resa target, alternative e opzionali.
2. Risolvere le quantità o elencare quelle ancora incerte.
3. Aggregare fabbisogni compatibili delle ricette e delle sezioni.
4. Allocare una sola volta le scorte confermate.
5. Individuare i prodotti compatibili nel contesto.
6. Selezionare confezioni per il fabbisogno completo e per quello mancante.
7. Congelare le scelte degli SKU e aggregare le quantità assegnate al medesimo SKU compatibile prima di un unico arrotondamento finale per prodotto.
8. Calcolare totali, coperture, avanzi e condizioni.
9. Applicare la regola del budget.
10. Creare uno snapshot immutabile.

Somme di preventivi di ricette indipendenti non sono un preventivo valido per un menu: le confezioni possono essere condivise.

### 12.3 Formule

Per un requisito aggregato `i`:

~~~text
r_i = quantità richiesta per la preparazione
a_i = quantità compatibile e confermata disponibile
d_i = max(0, r_i - a_i)
~~~

Per un prodotto candidato `p` con confezione utilizzabile `s_p` e prezzo applicabile `v_p`:

~~~text
n_i,p = ceil(d_i / s_p)
costo_mancante_i,p = n_i,p × v_p
avanzo_acquisto_i,p = n_i,p × s_p - d_i
~~~

Con `d_i = 0` non si acquista nessuna confezione. Per la spesa da zero usare `r_i` al posto di `d_i`.

Il candidato selezionato minimizza l'esborso richiesto, non il prezzo al chilogrammo. A parità: preferenza esplicita di marca se presente, minore avanzo, rilevazione più recente, ID stabile come ultimo spareggio.

Il costo consumato di una riga, con prodotto di riferimento scelto per la spesa da zero, è:

~~~text
consumo_i = r_i × (prezzo_confezione_riferimento / quantità_utilizzabile_riferimento)
~~~

Non sommare due allocazioni della stessa scorta o la stessa confezione due volte. Conservare il collegamento tra ogni quantità allocata e i requisiti a cui serve.

### 12.4 Limite dell'ottimizzazione R1

R1 valuta un singolo formato/SKU per gruppo di fabbisogno, acquistandone il numero necessario. Può confrontare più candidati e riunire richieste dello stesso SKU, ma non cerca tutte le combinazioni possibili di formati e promozioni incrociate.

La UI può dire **“Opzione meno costosa tra quelle confrontate”**, non “prezzo minimo assoluto”. La ricerca globale di combinazioni di formati è un incremento R2.

Se uno SKU soddisfa più gruppi, unire le quantità solo quando dimensione e attributi risultano compatibili. Dopo il congelamento non riaprire automaticamente la selezione degli SKU: aggregare, arrotondare una volta e distribuire quantità e costi ai requisiti con ordine stabile. Il procedimento termina senza cicli di rivalutazione e conserva tutti i vincoli originari; eventuali ulteriori risparmi richiedono un'altra strategia esplicita.

### 12.5 Prodotti sfusi e a peso variabile

Per un prodotto venduto a peso, utilizzare prezzo per unità, incremento minimo acquistabile e quantità scelta se questi dati sono disponibili.

Una confezione con peso stimato genera un costo indicativo. In R1 i prodotti con quantità acquistabile non determinata non possono dimostrare il rispetto di un budget rigoroso: `totalCents` resta nullo per la metrica coinvolta, mentre `estimatedTotalCents` può contenere la stima documentata. Anche la copertura quantitativa può rimanere incerta.

Un eventuale supporto R2 agli intervalli dovrà usare la quantità minima utilizzabile per assicurare il fabbisogno e il costo massimo per il budget, con campi distinti per stima, minimo e massimo. Una confezione da 450–550 g non garantisce da sola 500 g richiesti, neppure se si considera il suo prezzo massimo.

Il checkout effettivo non viene simulato quando il peso finale non è noto. La lista conserva “circa” e il prezzo unitario.

### 12.6 Promozioni

R1 supporta prezzi base e sconti diretti di cui sono noti contesto, validità e requisiti. Una promozione riservata alla tessera si applica solo se l'utente dichiara di possederla; non richiedere il numero della tessera.

Promozioni 3×2, coupon, soglie di carrello o prodotti abbinati si applicano solo se l'adapter e il motore hanno una regola specifica testata. In assenza, usare il prezzo base, oppure lasciare il prezzo non applicabile se non è disponibile.

Non cumulare promozioni salvo regola espressa. Le condizioni devono comparire nelle righe economiche, non essere nascoste in una nota generale.

### 12.7 Budget — FR-18

Input: importo in euro, modalità `total / per_person`, base `missing_purchase / full_purchase / consumption`. Default: totale e acquisti mancanti.

Se il budget è a persona, convertirlo una sola volta:

~~~text
budgetTotaleCents = budgetPerPersonaCents × numeroPersone
~~~

Il budget può essere zero. Il valore per persona mostrato dopo il calcolo è una divisione informativa del totale, non un arrotondamento da riutilizzare per rifare il budget.

Per ogni base il risultato è:

| Stato | Regola |
|---|---|
| `within` | Totale completo e ammissibile secondo freschezza/quantità/contesto, basato su rilevazioni o prezzi manuali e non stime generiche, ≤ budget |
| `over` | Totale ammissibile > budget, oppure subtotale ammissibile già > budget |
| `unknown` | Informazioni insufficienti a provare uno dei due casi |

Un subtotale con prezzi non più ammissibili non è un limite inferiore affidabile del prezzo attuale. Non classificare `over` usando soltanto osservazioni scadute.

I risultati `within` vengono etichettati **“Entro il budget stimato”**. Neppure una copertura completa costituisce promessa sul totale futuro alla cassa.

### 12.8 Prezzi mancanti, copertura e approssimazione

Ogni metrica restituisce almeno:

~~~text
totalCents: numero | null
estimatedTotalCents: numero | null
knownSubtotalCents: numero
eligibleSubtotalCents: numero
coverage: complete | partial | none
freshness: fresh | stale | mixed | not_applicable
quality: observed | manual | estimated | mixed | demo
unresolvedRequirements: elenco di ID e motivi
~~~

`totalCents` è valorizzato solo per un calcolo completo basato su quantità/prezzi determinati; può comunque essere vecchio, condizione espressa da freshness. `estimatedTotalCents` coincide con quel valore nei casi determinati e può contenere un valore indicativo completo quando esistono stime esplicite; rimane nullo se non è stimabile l'intero fabbisogno. La presenza di questa stima non abilita lo stato within.

`knownSubtotalCents` comprende soltanto le righe determinate. Per la prova “già oltre budget” usare il loro sottoinsieme ammissibile per freschezza e contesto, esposto come `eligibleSubtotalCents`. Non usare indiscriminatamente un subtotale storico.

La copertura “4 ingredienti su 5” conta gruppi di fabbisogno, non valore economico. Non convertirla in “80% del costo noto”.

Se nessun acquisto è necessario e le quantità sono confermate, la spesa mancante è 0 €, con copertura completa e freschezza non applicabile, anche senza prezzi. Il costo consumato può restare sconosciuto.

L'utente può mostrare risultati con stime indicative in un blocco distinto. R1 non genera automaticamente prezzi medi nazionali senza un dataset definito; `reference_estimate` resta utilizzabile solo con fonte e metodo registrati.

### 12.9 Costi accessori

Il budget predefinito riguarda gli ingredienti. Consegna, servizio, borse, cauzioni e minimo d'ordine devono essere campi separati quando rilevanti. Un totale ingredienti sotto il budget non implica un ordine online effettuabile.

Se è selezionato un canale con minimo noto non raggiunto, mostrare “Minimo d'ordine non raggiunto”. Se i costi accessori non sono noti, non mostrare “totale checkout”.

R2 può aggiungere una base `checkout` soltanto quando il provider restituisce tutte le condizioni necessarie. R1 non ordina nulla.

### 12.10 Precisione e arrotondamento

Denaro pagabile in centesimi interi. Quantità normalizzate in decimali esatti con precisione sufficiente, fino a 6 cifre decimali; usare una libreria decimale o una rappresentazione intera/rational verificata, non float binari non controllati.

I costi proporzionali si mantengono ad alta precisione e il totale si arrotonda una sola volta con criterio half-up. Le righe visualizzate devono sommare al totale mostrato: distribuire l'eventuale differenza di centesimi con un algoritmo deterministico dei resti maggiori e mantenere il valore non arrotondato.

I costi delle confezioni intere si sommano direttamente in centesimi. Quantità e prezzi non possono essere negativi; confezioni di quantità nulla vengono rifiutate.

### 12.11 Snapshot e invalidazione

Un preventivo contiene `quoteId`, `engineVersion`, revisioni ricette, contesto, porzioni, configurazione delle alternative, dispensa/versione, conferme, osservazioni utilizzate, prodotti, allocazioni, assunzioni, totali e motivi di incompletezza.

Default `recheckAfter`: 15 minuti o prima scadenza rilevante, se precedente. È un suggerimento tecnico di ricontrollo, non una validità commerciale.

Cambiare persone, negozio, canale, dispensa, prodotto o quantità genera una nuova stima. Un preventivo vecchio resta immutato e viene indicato come superato quando riaperto in un contesto differente.

## 13. Ricerca, filtri e suggerimenti

### 13.1 Un motore, più preset — FR-19

Tutti i preset producono un unico oggetto di filtri. Devono poter essere combinati: per esempio “primo facile, massimo 30 minuti, due persone, dispensa Casa, massimo due ingredienti extra, 12 € da spendere”.

Le categorie selezionate sono in OR tra loro; gruppi di filtri diversi sono in AND. Restrizioni obbligatorie e attrezzature necessarie hanno tutte valore vincolante.

| Preset | Default |
|---|---|
| Sorprendimi | Tre candidati validi; varietà e nessuna ripetizione recente |
| Svuota frigo | Massimo 2 ingredienti extra, modificabile da 0 a 10 |
| Zero sbatti | Difficoltà very_easy/easy, tempo totale ≤ 30 minuti |
| Oggi facciamo gli chef | Difficoltà medium/hard; nessun limite di tempo implicito |
| Ho un budget | Apertura del controllo economico e del contesto prezzi |
| Occasione | Tag scelto; nessuna modifica silenziosa degli altri filtri |

Per “zero sbatti” il tempo attivo viene mostrato se noto. Non presumere 15 minuti di lavoro attivo quando la fonte non lo specifica. Un eventuale limite sul tempo attivo è un filtro separato e rigido.

### 13.2 Definizione degli ingredienti extra

Un ingrediente extra è un gruppo canonico obbligatorio con fabbisogno ancora da coprire. Più righe uguali in sezioni diverse contano una volta se aggregabili. Tre confezioni dello stesso ingrediente non sono tre ingredienti extra.

Una scorta parziale conta come un ingrediente da integrare. Le scorte ignote producono un intervallo: `extraMin` è il numero di gruppi certamente mancanti; `extraMax` aggiunge i gruppi obbligatori ancora incerti, senza duplicazioni.

Un limite è rispettato quando `extraMax <= limite`, superato quando `extraMin > limite` e incerto negli altri casi. Vale per qualsiasi limite: due mancanti certi più tre quantità ignote non dimostrano “massimo due extra”.

Gli opzionali non selezionati non contano. Condimenti necessari contano salvo effettiva disponibilità o esclusione ammessa e dichiarata.

### 13.3 Selezione dei candidati

Ordine obbligatorio:

1. Visibilità e autorizzazione della ricetta.
2. Selezione di alternative compatibili e controllo definitivo dei vincoli alimentari/esclusioni rigide.
3. Categoria, occasione, attrezzatura, difficoltà e tempi.
4. Resa, fabbisogni della stessa variante selezionata e disponibilità.
5. Limite agli ingredienti extra.
6. Valutazione economica e budget quando richiesti.
7. Ordinamento e varietà.

Per ogni gruppo di alternative mantenere la scelta esplicita dell'utente se compatibile; altrimenti scegliere il primo ramo compatibile nell'ordine editoriale, rendendolo visibile. Se non è possibile verificare la compatibilità, chiedere conferma o escludere il candidato dalla ricerca rigorosa. Controllare i vincoli sulla variante selezionata, non sull'unione di tutti i rami. R1 non cerca la combinazione economicamente ottima di tutte le alternative.

Non rilassare automaticamente vincoli per riempire la schermata. In assenza di risultati, proporre modifiche esplicite a tempo, budget o extra; le esclusioni alimentari non fanno parte dei suggerimenti automatici di allentamento.

### 13.4 Ordinamento iniziale

Usare ordinamenti lessicografici spiegabili:

| Modalità | Ordine |
|---|---|
| Dispensa | Meno extra → meno quantità irrisolte → spesa mancante minore tra costi comparabili → tempo → ID stabile |
| Budget | Entro budget ammissibile → spesa secondo la base scelta → extra → tempo → ID |
| Veloce | Tempo totale → difficoltà → extra → costo comparabile → ID |
| Catalogo | Rilevanza testuale → filtri/preset → titolo e ID |
| Preferenze | Penalità dichiarate per ingredienti non graditi; mai modifica di un vincolo rigido |

Un prezzo ignoto non viene ordinato come 0 €. Costi di copertura differente non sono confrontati come se fossero equivalenti.

Le ragioni mostrate corrispondono ai fattori usati nell'ordinamento. Non servono pesi di machine learning nella R1.

### 13.5 Casualità controllata

Sorprendimi estrae tra candidati compatibili con un seed per sessione e una cronologia degli ultimi 20 ID proposti. Non ripete finché esistono alternative sufficienti; quando il bacino è esaurito lo dichiara e permette di ricominciare.

La diversità per categoria/ingrediente principale è un criterio successivo ai vincoli. Non deve portare una ricetta fuori budget per “variare”.

### 13.6 Ricerca e scalabilità iniziale

La ricerca consulta dati già presenti nel database, mai tutti i siti esterni durante una richiesta. Le valutazioni delle ricette devono usare caricamenti aggregati di ingredienti, mapping e prezzi, evitando query per singola riga.

Obiettivo iniziale: fino a 2.000 ricette pubbliche e 100 private per ospite. Le query con budget devono valutare l'insieme dei candidati visibili prima di paginare i risultati ordinati; non filtrare solo la prima pagina e poi dichiarare assenza di ricette.

Superare questi limiti richiede una misura e un'estensione esplicita dell'indice o del processo di ricerca. Non troncare i candidati senza renderlo visibile. La R1 deve rifiutare nuove pubblicazioni/importazioni oltre i limiti configurati con un errore chiaro, anziché far sparire ricette dalla ricerca.


## 14. Modalità gruppo

### 14.1 Obiettivo e limiti — FR-20

Permettere a una coppia o a un gruppo di scegliere dal proprio browser senza obbligare nessuno a registrarsi. La stanza dura 72 ore per default e ammette fino a 12 partecipanti; entrambi i limiti sono configurabili.

Il numero di commensali è impostato dall'host ed è indipendente dai votanti. Una persona può usare il telefono per una coppia, oppure il pasto può includere persone che non votano.

La modalità con un telefono condiviso può essere realizzata con i normali controlli dell'host; non simulare più identità sicure sullo stesso browser. Voti distinti per persona richiedono sessioni/membership distinte.

### 14.2 Ruoli

| Operazione | Host | Membro |
|---|---|---|
| Modificare porzioni, budget, negozio, candidati | Sì | No |
| Modificare i propri gusti e vincoli | Sì | Sì |
| Leggere la propria restrizione dettagliata | Sì | Sì |
| Leggere dati privati degli altri | No | No |
| Votare e modificare il proprio voto | Sì | Sì |
| Avviare un round o confermare una scelta | Sì | No |
| Spuntare la lista della stanza | Sì | Sì |
| Modificare ricette/quantità strutturali della lista | Sì | No |
| Aggiungere una nota o una riga manuale alla lista | Sì | Sì |
| Rimuovere partecipanti o ruotare l'invito | Sì | No |
| Uscire dalla stanza | Chiude la stanza, con avviso | Abbandona la propria membership |

I vincoli obbligatori sono applicati come unione delle esigenze dei membri inclusi e dei commensali non votanti rappresentati dall'host, registrati in `representedGuestConstraints`. L'host vede una descrizione aggregata, senza assegnare allergie o altri dettagli personali a nomi specifici.

All'ingresso si propone una copia delle preferenze personali da confermare per questa stanza. Da quel momento la configurazione della stanza è autonoma: cambiare le preferenze generali non modifica silenziosamente gruppi già aperti. Il membro può aggiornarle esplicitamente nella stanza, con invalidazione del round quando necessaria.

### 14.3 Ingresso

L'host crea la stanza con nome facoltativo, persone, filtri, contesto prezzi e disponibilità condivise. Il backend restituisce ID della stanza e token d'invito ad alta entropia.

Il visitatore apre il link, legge l'ambito della condivisione, sceglie un nome e conferma l'ingresso. Il token permette di entrare, non di amministrare la stanza. Il nome non è una credenziale.

Il link può essere copiato o visualizzato come QR generato localmente. Non inviare messaggi o inviti automaticamente a contatti.

Rientrare con la stessa sessione ripristina la membership. Disconnettersi non significa abbandonare la stanza. Se l'host perde definitivamente la sessione, R1 non consente recuperi basati sul solo nome: occorre una nuova stanza.

### 14.4 Stati e round

Stati persistenti della stanza: `lobby → voting → chosen → closed`. `expired` è raggiungibile da ogni stato attivo. I risultati sono una vista derivata mentre il round è voting: l'host può selezionare un candidato già concordato senza attendere voti su tutte le altre ricette. L'host può riaprire la configurazione prima della chiusura, creando un nuovo round. Dopo chosen i voti del round scelto sono bloccati.

Ogni round congela:

- Elenco dei membri votanti inclusi.
- Vincoli aggregati e numero di commensali.
- Budget, base economica, negozio e canale.
- Snapshot delle disponibilità condivise.
- Da 3 a 12 ricette candidate, con revisioni e preventivi disponibili.
- Versione delle regole di classificazione del risultato.

Se i filtri producono solo uno o due candidati, il round può comunque iniziare dopo che l'host vede il numero reale. Non inventare candidati per raggiungere il minimo consigliato.

Cambiare membri, vincoli rigidi, persone, budget, ricette o contesto dei prezzi invalida il round corrente e ne richiede uno nuovo. I voti precedenti rimangono storici e non vengono applicati ai nuovi dati.

Un nuovo visitatore durante il voto rimane in attesa; può essere incluso soltanto con un nuovo round. Un nuovo vincolo rigido di un membro incluso invalida immediatamente la scelta corrente, anche se l'host non è online.

### 14.5 Voti e risultato

Voti ammessi: `yes`, `maybe`, `no`. Assenza di voto: `null`, stato distinto.

Per ogni ricetta:

| Esito | Condizione |
|---|---|
| Accordo unanime | Tutti i membri inclusi hanno votato sì |
| Compromesso | Tutti hanno votato, nessun no e almeno un sì |
| Indecisione condivisa | Tutti hanno votato forse |
| Non condivisa da tutti | Almeno un no |
| In attesa | Manca almeno un voto |

Il server determina i risultati. Un membro non votante non conta come sì e non viene rimosso dopo un timeout.

Tutti possono leggere i conteggi aggregati; i voti individuali sono privati nella R1. Mostrare chi deve ancora completare le schede senza esporre le preferenze dettagliate.

Spareggio tra più ricette: categoria dell'esito → più sì → minor spesa comparabile → minor tempo noto → ordine stabile del round. L'host può scegliere tra gli accordi e i compromessi mostrati. L'azione “sorteggia” opera solo sull'insieme selezionabile.

Una ricetta con almeno un no non viene confermata come decisione condivisa nella R1. L'host può riaprire la discussione o un nuovo round. Nessun testo “tutti d'accordo” è mostrato per un compromesso.

Le categorie sono applicate senza sovrapposizioni: accordo prima di compromesso; compromesso richiede anche almeno un forse; indecisione richiede tutti forse. Il numero di voti mancanti è un campo separato. Un veto può essere già visibile mentre altri devono ancora votare, ma `selectable=true` richiede sempre tutti i voti e un accordo o compromesso completo.

### 14.6 Scelta finale e aggiornamento prezzi

Prima di confermare la scelta il backend controlla versione del round, vincoli e preventivo. Se prezzi o condizioni rilevanti sono cambiati, genera una nuova stima.

Se cambia il rispetto del budget o il contenuto sostanziale della proposta, chiedere un nuovo round. Se cambia solo una rilevazione mantenendo prodotti, quantità, vincoli e costo entro il limite, mostrare il delta all'host; richiedere comunque conferma del riepilogo aggiornato.

Quando una variazione richiede conferma, choose risponde `409 QUOTE_CHANGED` con nuovo quoteId e delta, senza concludere la scelta. L'host vede il riepilogo e invia una seconda richiesta con la versione e la stima aggiornate. Il server verifica che quote, candidato, stanza, porzioni e contesto coincidano; un quoteId valido ma estraneo non è accettabile.

La scelta crea una lista condivisa collegata alla revisione e alla nuova stima. Non effettua acquisti.

Includere volontariamente una ricetta privata nel round concede ai membri autorizzati la lettura di quella revisione e dello snapshot condiviso, solo nel contesto della stanza e nei limiti dei permessi della fonte. Non cambia la visibilità pubblica né concede accesso alle altre ricette, alla dispensa o alle osservazioni private sottostanti. L'accesso termina con la rimozione del membro o la rimozione definitiva della stanza; l'eventuale periodo di sola lettura segue la retention.

### 14.7 Sincronizzazione e scadenza

Polling ogni 3 secondi mentre la stanza è visibile, sospeso in scheda nascosta; aggiornamento immediato al ritorno. Usare `ETag`/versione per evitare payload inutili. Dopo errori applicare backoff e mostrare lo stato della connessione.

Il voto è un upsert su round, membro e ricetta; i retry non creano voti aggiuntivi. Una risposta appartenente a un round vecchio non deve cambiare il round corrente.

A scadenza impedire nuove mutazioni. Prima della scadenza l'host può copiare la lista nella propria area privata. Revocare il link blocca nuovi ingressi; rimuovere un membro revoca il suo accesso, che è un'azione separata.

## 15. Liste della spesa

### 15.1 Generazione — FR-21

Una lista può contenere una o più ricette con porzioni indipendenti. Aggregare fabbisogni compatibili prima di sottrarre scorte e calcolare confezioni.

Ogni riga riporta ingrediente/prodotto, quantità richiesta, quantità mancante, numero e formato delle confezioni, prezzo, motivo dell'incertezza e ricette che contribuiscono al fabbisogno.

Righe strutturate derivanti da ricette e righe aggiunte a mano sono distinte. Una nota “tovaglioli” non deve essere reinterpretata come ingrediente della ricetta.

Una riga aggiunta a mano può essere assegnata a una ricetta della lista, senza entrare nella ricetta né nelle sue dosi. Ogni riga si può togliere; quella chiesta da una ricetta si può rimettere e resta tolta quando la lista si ricalcola.

### 15.2 Interazioni

Raggruppamento per reparto: ortofrutta, carne/pesce, latticini/uova, dispensa, surgelati e altro. I reparti sono indicativi e modificabili, non una mappa garantita del negozio.

Spunta tramite `checked=true/false`, mai tramite un endpoint che inverte ciecamente il valore. La riga spuntata conserva quantità e prezzo osservato; non prova che l'acquisto sia avvenuto esattamente a quel prezzo.

Permettere note, quantità acquistata facoltativa, prodotto effettivo e prezzo pagato facoltativo. Dati di acquisto effettivi diventano un'osservazione manuale solo dopo un comando esplicito, non una correzione silenziosa della fonte.

Azioni: copia testo, stampa via browser, copia nella propria area, condivisione della lista nella stanza. La condivisione esterna al gruppo come link indipendente può arrivare in R2; non creare automaticamente una pagina pubblica indicizzabile.

### 15.3 Ricalcolo

Cambiare ricette o porzioni produce una proposta di aggiornamento della lista. Conservare le righe manuali e identificare quelle già acquistate.

Un acquisto registrato può coprire il nuovo fabbisogno della lista solo quando è esplicitamente marcato come disponibile per quella preparazione; non considerarlo implicitamente anche in dispensa, duplicando la disponibilità.

Se una riga acquistata diventa superflua, conservarla nella sezione “già acquistato, non più necessario”. Se cresce il fabbisogno, mostrare l'integrazione necessaria. Non cancellare spunte o prodotti manualmente sostituiti.

Il ricalcolo produce un `recalculationId` immutabile salvato dal server, con listId, baseListVersion, input/versioni, proposedQuoteId, differenze e scadenza di 15 minuti. L'applicazione accetta quel solo ID e expectedVersion: non considera autoritativi righe o importi rimandati dal browser.

Il server verifica appartenenza, validità e versioni ancora coerenti; una proposta applicata restituisce lo stesso risultato al retry. Un conflitto della lista o della dispensa richiede una nuova preview, conservando le scelte manuali dell'utente.

### 15.4 Lista condivisa

I membri possono spuntare e aggiungere righe manuali; le modifiche a quantità/ricette di origine sono riservate all'host. Le operazioni usano ID di riga stabili, non indici dell'array.

Non mostrare l'intera dispensa dell'host. Il listato deve contenere soltanto ciò che è necessario per comprare e le disponibilità che l'host ha esplicitamente condiviso.

### 15.5 Assenza di connessione

In R1 una pagina già aperta può mantenere la lista in memoria, ma non promette accesso offline dopo chiusura o ricaricamento.

Se manca connessione, mostrare “modifiche non salvate” e non confermare una spunta condivisa come sincronizzata. È ammesso conservare una bozza locale temporanea; al ritorno verificare versione e riconciliare esplicitamente.

## 16. Modalità cucina, preferiti e storico

### 16.1 Cucina — FR-22

Mostrare un passaggio alla volta, indice dei passi e possibilità di tornare indietro. Le istruzioni esistono solo se autorizzate e disponibili; altrimenti rimandare alla fonte.

Timer soltanto per durate esplicite o inserite dall'utente. Conservare un istante di fine, non un contatore che presume che il browser rimanga attivo. Al ritorno alla pagina ricostruire il tempo rimanente.

Un segnale acustico richiede azione/consenso compatibile con il browser e ha sempre un equivalente visivo. Nessuna promessa di allarme quando browser o dispositivo sono chiusi.

Salvare l'avanzamento per sessione e revisione. Cambiare versione della ricetta non deve spostare l'utente nel passo sbagliato.

A conclusione mostrare “Hai cucinato?” con aggiornamento facoltativo della dispensa e giudizio privato. Il completamento dei passi non consuma automaticamente ingredienti.

### 16.2 Preferiti e storico — FR-23

Preferiti consultabili dal medesimo browser/sessione. Storico delle ricette cucinate e feedback semplice “rifarei / così così / non rifarei”, con note private facoltative.

La ricerca può penalizzare ricette appena cucinate se l'utente attiva “evita quelle recenti”; non renderle invisibili in tutto il catalogo.

Esportazione JSON dei dati personali: ricette proprie, preferiti, dispense, liste e storico nei limiti dei contenuti esportabili. I riferimenti a ricette di terzi includono ID e fonte, senza espandere contenuti non redistribuibili.

## 17. Funzionalità successive già previste

Queste sezioni definiscono la direzione e i contratti essenziali di R2. Non sono blocchi da implementare prima del flusso principale.

### 17.1 Account e sincronizzazione — FR-24

Aggiungere accesso attraverso un provider/libreria di autenticazione mantenuta, preferibilmente email con link o un provider OAuth scelto al momento dell'implementazione.

L'account associa il principal ospite a un'identità verificata e permette più sessioni. Collegare un ospite a un account già esistente richiede una fusione esplicita: liste separate preservate, preferiti uniti, lotti di dispensa non sommati se potrebbero essere copie degli stessi beni.

Nessuna password implementata artigianalmente, nessun endpoint di login dimostrativo lasciato in produzione. La scelta del servizio di email e del provider è un gate solo per R2.

Accettazione: accesso da due browser agli stessi dati e migrazione ospite senza perdita o duplicazione di scorte.

### 17.2 Confronto negozi — FR-25

Calcolare l'intera stessa lista in ciascun contesto separatamente, usando medesimi fabbisogni, dispensa, vincoli e base economica.

Mostrare totale, righe mancanti, data, canale e costi accessori. Un negozio con un prezzo mancante non può essere dichiarato vincitore per il solo subtotale più basso.

Default: confronto tra negozi singoli, non percorso che compra ogni prodotto in un negozio diverso. La spesa distribuita è una funzione ulteriore con numero massimo di negozi e costo degli spostamenti espliciti.

Accettazione: una lista incompleta non batte automaticamente un preventivo completo e ogni differenza rimane ispezionabile.

### 17.3 Menu completo — FR-26

L'utente sceglie le portate, le persone, il budget complessivo e il tempo. Il sistema compone più ricette e calcola un unico fabbisogno aggregato.

Il tempo di un menu non è la somma ingenua dei tempi né il massimo senza considerare dipendenze e attrezzature. Nella prima versione della funzione mostrare i tempi delle singole ricette e indicare quando il tempo complessivo non è stimato.

Accettazione: 200 g di pasta in due ricette consumano un'unica disponibilità di 400 g; le confezioni non vengono raddoppiate.

### 17.4 Avanzi e ricette complementari — FR-27

Usare avanzi **previsti** delle confezioni acquistate oppure scorte confermate per proporre un piatto successivo. Distinguere “avanzo previsto” da “presente in dispensa”.

La proposta deve dire quale ingrediente riutilizza e quanto resta da comprare. Non attribuire automaticamente scadenze o condizioni di conservazione non conosciute.

Accettazione: un avanzo non confermato non viene trattato come scorta certa per un altro budget rigoroso.

### 17.5 Modalità offerte — FR-28

Suggerire ricette a partire da promozioni valide e applicabili. Ordinare in base alla spesa complessiva, non soltanto alla percentuale di sconto di un ingrediente.

Accettazione: un'offerta con tessera disattivata non riduce il totale; un'offerta scaduta non continua a influenzare i suggerimenti.

### 17.6 Foto, barcode e scontrini — FR-29

Il riconoscimento crea una bozza da confermare: ingrediente, quantità, confezione e scadenza, con stato sconosciuto dove non sono leggibili.

Una foto del frigo non prova quantità o freschezza. Uno scontrino non prova disponibilità attuale. Non pubblicare immagini o informazioni del punto vendita/utente senza una funzione specifica.

Per foto private: caricamento limitato, rimozione metadati non necessari, scadenza del file e possibilità di cancellazione. Il modello non ottiene accesso generalizzato alla dispensa.

Accettazione: nessun riconoscimento modifica le scorte o completa un preventivo prima della conferma.

### 17.7 Richieste in linguaggio naturale — FR-30

Esempio: “Siamo in quattro, ho zucchine e uova, voglio spendere al massimo 12 euro”.

Il modello trasforma il testo in una bozza dello stesso oggetto filtri. Mostrare persone, budget, ingredienti, tempo e ambiguità prima di applicare i cambiamenti significativi.

La ricerca e i calcoli rimangono gli stessi del percorso manuale. Un modello indisponibile non blocca il sito. Il provider AI è sostituibile, le chiavi restano sul server e sono applicati limiti di costo e timeout.

Contenuti di una fonte con `sendToAIAllowed=false` non devono essere inoltrati al modello, nemmeno attraverso log o un contesto di conversazione automatico.

Accettazione: il testo interpretato non crea ricette “esistenti”, prodotti, prezzi o certificazioni inesistenti.

### 17.8 Pannello operatore — FR-31

Dashboard per errori di importazione, ingredienti irrisolti, mapping prodotto, fonti abilitate, permessi, prezzo anomalo e freschezza. Audit delle modifiche che influenzano il catalogo pubblico.

Accettazione: accesso riservato e possibilità di disabilitare un provider senza cancellare preventivi storici o rendere inutilizzabile il sito.


## 18. Architettura React e backend

### 18.1 Stack di riferimento

| Componente | Scelta proposta | Perché serve |
|---|---|---|
| Frontend | React + TypeScript strict | Interfaccia richiesta e contratti tipizzati |
| Build | Vite | Sviluppo e build del sito |
| Routing | React Router | Pagine, parametri, navigazione e ripristino del contesto |
| Dati remoti | TanStack Query | Cache di letture, invalidazioni e stato delle mutazioni |
| Stile | CSS Modules e variabili CSS | Design coerente senza imporre un secondo framework |
| API | Hono su Node.js | API TypeScript compatte e middleware |
| Validazione | Zod | Validazione runtime di input e contratti |
| Database | PostgreSQL | Dati relazionali, transazioni, concorrenza e job |
| Accesso DB | Drizzle ORM e migrazioni SQL revisionate | Schema esplicito, query e migrazioni |
| Precisione | Libreria decimale mantenuta, per esempio decimal.js | Quantità/costi proporzionali esatti |
| Test logici | Vitest | Motore dei costi, parser e regole |
| Test componenti | React Testing Library | Interazioni e stati importanti |
| Test browser | Playwright | Percorsi completi e più sessioni di gruppo |
| Package manager | pnpm con lockfile | Installazioni riproducibili e workspace condivisi |

La documentazione React descrive l'opzione di costruire un sito con un build tool come Vite, evidenziando che routing e altre funzionalità vanno aggiunti. Hono documenta l'adapter Node; TanStack Query e Drizzle documentano rispettivamente gestione dello stato remoto e accesso ai dati TypeScript [S08], [S09], [S10], [S11].

Non fissare versioni “latest” in produzione. All'avvio dello sviluppo selezionare release stabili compatibili, verificare i requisiti Node dei pacchetti, registrare le versioni nel manifest, nel lockfile e nel README. Non inventare in questa specifica una compatibilità non provata.

### 18.2 Componenti e confini

~~~mermaid
flowchart TD
    UI["Browser: React"] --> API["API: dominio e autorizzazioni"]
    API --> DB["PostgreSQL"]
    Worker["Worker: import e aggiornamenti"] --> DB
    Worker --> Sources["Fonti abilitate"]
    API --> Jobs["Job persistenti"]
    Jobs --> Worker
~~~

“Job persistenti” è una tabella del medesimo database, non un servizio aggiuntivo. API e worker condividono repository e moduli di dominio; possono essere processi separati dello stesso deploy.

Il browser non interroga direttamente i siti dei supermercati per aggirare CORS. Il server custodisce accessi, limiti, adapter e politiche delle fonti.

### 18.3 Struttura proposta per un nuovo repository

| Percorso | Responsabilità |
|---|---|
| `apps/web/src/app` | Router, provider e shell |
| `apps/web/src/features/catalog` | Catalogo, dettaglio, ricerca |
| `apps/web/src/features/pantry` | Dispense |
| `apps/web/src/features/pricing` | Contesti, preventivi e costi |
| `apps/web/src/features/imports` | Import e revisione |
| `apps/web/src/features/rooms` | Stanze e voti |
| `apps/web/src/features/shopping` | Liste |
| `apps/web/src/features/cooking` | Passi e timer |
| `apps/web/src/components/ui` | Componenti condivisi accessibili |
| `apps/web/src/styles` | Token, temi e base |
| `apps/api/src/routes` | Endpoint e validazione degli accessi |
| `apps/api/src/services` | Casi d'uso e transazioni |
| `apps/api/src/providers` | Adapter ricette e prezzi |
| `apps/api/src/security` | Sessioni, autorizzazioni e fetch sicuro |
| `apps/api/src/worker` | Esecuzione dei job |
| `packages/domain` | Quantità, allocazione, costi, regole di ricerca e voto |
| `packages/contracts` | Schemi di input/output condivisi |
| `packages/db` | Schema, query e migrazioni |
| `tests/fixtures` | Dati sintetici e payload consentiti |
| `tests/e2e` | Percorsi browser |
| `docs` | Specifica, decisioni, provider e operatività |

I moduli dominio non devono importare React, browser, ORM o client HTTP. Ricevono dati e restituiscono risultati deterministici.

Non creare una cartella per ogni singolo pulsante o duplicare i contratti API nei componenti. La struttura può essere adattata se il repository esistente ha convenzioni equivalenti.

### 18.4 Ownership dello stato

PostgreSQL è autorevole per catalogo, prezzi, dati personali, stanze e liste. TanStack Query contiene copie cache, non un secondo archivio indipendente.

Il browser conserva tema, filtri generici, bozze non inviate e avanzamento UI. Non contiene chiavi di provider, credenziali del database o token amministrativi.

L'URL contiene testo di ricerca e filtri generici condivisibili. Dispense, restrizioni personali e token di accesso non vengono serializzati in query pubbliche.

### 18.5 Scelte e alternative

**SPA React con API.** È il default per il prodotto interattivo richiesto. Rende semplice separare fetch esterni e frontend. Introduce API e gestione esplicita di routing/stato; il traffico organico SEO non è il primo obiettivo.

**SSR/SSG.** Possibile incremento quando la pubblicazione di un catalogo indicizzabile diventa un obiettivo misurato. Non è necessario migrare ora a Next.js, né sostenere che React da solo risolva l'indicizzazione.

**Monolite modulare.** Un solo dominio e database evitano sincronizzazione tra servizi per dispensa, quote e gruppi. Worker separato solo per isolare attività lente.

**Polling per i gruppi.** Sufficiente per decisioni culinarie e più semplice da gestire. WebSocket/SSE solo dopo misure che giustifichino il cambiamento.

**Guest sul backend.** Unifica autorizzazioni e dati condivisi e prepara il passaggio ad account. Richiede un messaggio chiaro sulla perdita di accesso quando si eliminano i cookie.

**Niente AI obbligatoria.** Normalizzazione assistita e ricerca naturale rimangono adapter successivi; gli algoritmi base continuano a funzionare autonomamente.

## 19. Modello dei dati

### 19.1 Convenzioni comuni

ID opachi UUID. Timestamp UTC con fuso di visualizzazione Europe/Rome per i contesti italiani. Quantità `numeric(20,6)`, serializzate come stringhe decimali nelle API. Prezzi in centesimi interi e valuta esplicita.

Ogni risorsa modificabile ha `created_at`, `updated_at` e `version` monotona. Ogni risorsa privata ha `owner_principal_id` oppure appartenenza a una stanza autorizzata. Le tabelle solo append, come osservazioni e revisioni, non vengono modificate in-place.

Stringhe ricevute dall'utente hanno limiti espliciti. Enum e vincoli essenziali sono verificati sia nel contratto API sia nel database quando possibile.

### 19.2 Identità e dati personali

| Entità | Campi essenziali | Vincoli |
|---|---|---|
| `principals` | id, kind guest/account/operator, last_active_at, expires_at | Account in R2; operator solo da provisioning controllato |
| `sessions` | id, principal_id, token_hash, expires_at, last_seen_at | Hash univoco; revocabile |
| `preferences` | principal_id, locale, theme, soft_preferences, private_constraints | Un record per principal; dati privati |
| `pantries` | id, owner_principal_id, name, version | Nomi non usati come autorizzazione |
| `pantry_lots` | id, pantry_id, ingredient_id, product_id?, quantity?, unit, quantity_state, expires_on? | Quantità ≥ 0; unità coerente |
| `inventory_events` | id, pantry_id, type, adjustments, operation_id, created_by | Evento immutabile e idempotente |
| `favorites` | principal_id, recipe_id | Coppia univoca |
| `cooking_records` | id, principal_id, recipe_version_id, portions, feedback, note?, cooked_at | Conferma di consumo distinta |
| `cooking_progress` | principal_id, recipe_version_id, step_id, timers | Nessun reset su refresh |

Non memorizzare “sufficiente” come quantità infinita nel lotto. Le conferme sono record del piano/preventivo con requisito, quantità coperta e versione.

### 19.3 Ricette e normalizzazione

| Entità | Campi essenziali | Vincoli |
|---|---|---|
| `recipe_sources` | id, hosts, status, permissions, rights_reference, reviewed_at, parser_version | Policy non modificabile dagli ospiti |
| `recipes` | id, owner?, visibility, source_id?, canonical_url?, current_version_id, status | Fonte/URL/ambito deduplicabili |
| `recipe_versions` | id, recipe_id, revision, title, raw_yield, normalized_yield, times, difficulty, content, provenance | Revisione univoca e immutabile |
| `recipe_ingredients` | id, recipe_version_id, section, position, raw_text, canonical_id?, quantities, unit, attributes, optional, alternative_group_id? | Posizione stabile per revisione |
| `recipe_steps` | id, recipe_version_id, section, position, text, timers, ingredient_refs | Contenuto soggetto ai permessi |
| `tags`, `recipe_tags` | tipo, slug, label, associazione | Slug univoco per tipo |
| `ingredients` | id, canonical_name, base_dimension, attributes, safety_metadata | Nessun sinonimo che cambi identità |
| `ingredient_aliases` | alias normalizzato, locale, ingredient_id, scope, status | Ambiguità ammesse, mai risolte implicitamente |
| `unit_conversions` | ingredient_id?, from_unit, to_unit, factor, provenance, status | Conversioni specifiche quando necessarie |
| `import_batches` | id, owner, job_id, status, requested_count | Visibilità privata |
| `import_items` | id, batch_id, input_ref, status, draft_id?, error_code? | Un risultato per input |
| `recipe_drafts` | id, owner, extracted_fields, resolutions, source_id, status | Non ricercabili nel catalogo pubblico |

Dati originali completi possono essere conservati solo se la policy della fonte lo permette; altrimenti conservare i campi ammessi e i riferimenti necessari. Gli hash non sostituiscono i contenuti da mostrare, ma aiutano a rilevare aggiornamenti.

### 19.4 Prezzi e preventivi

| Entità | Campi essenziali | Vincoli |
|---|---|---|
| `price_providers` | id, adapter, status, capabilities, policy, last_success_at | Configurazione operatore |
| `retailers` | id, name | Identità di catena |
| `stores` | id, retailer_id?, name, address?, city?, postal_code?, coordinates?, owner? | Luogo fisico facoltativo per contesti online |
| `sales_contexts` | id, provider_id?, store_id?, area?, channel, fulfillment?, currency, scope, owner_principal_id? | Almeno store o area; owner obbligatorio per scope private |
| `products` | id, provider_id?, external_id?, gtin?, name, brand?, package, attributes, scope, owner_principal_id? | Identità stabile; prodotti manuali privati |
| `product_matches` | product_id, ingredient_id, constraints, status, scope, owner_principal_id? | Candidati e match approvati distinti; ambito verificato |
| `price_observations` | id, product_id, context_id, money, package_snapshot, conditions, observed_at, fetched_at, source_type, owner? | Immutabili; fonte/ambito sempre presenti |
| `quotes` | id, owner/room, request_hash, engine_version, input_snapshot, output_snapshot, created_at, recheck_after | Immutabili |
| `quote_assumptions` | quote_id, requirement_id, kind, value, confirmed_by | Nessuna conferma senza attore |
| `quote_links` | quote_id, recipe_version_id, observation_id? | Tracciabilità, senza obbligo di conservare risorse eliminate per sempre |

Il corpo dello snapshot conserva i valori necessari a interpretare il calcolo anche quando le osservazioni non sono più nelle viste correnti. Non includere per comodità copie integrali delle istruzioni o dati personali non necessari.

### 19.5 Gruppi e liste

| Entità | Campi essenziali | Vincoli |
|---|---|---|
| `rooms` | id, host_principal_id, state, settings, active_round_id?, expires_at, version | Host autorevole |
| `room_invites` | id, room_id, token_hash, expires_at, revoked_at? | Token separato dal ruolo |
| `room_members` | id, room_id, principal_id, display_name, state, private_constraints | Un principal attivo per stanza |
| `room_pantry_snapshots` | id, room_id, revision, explicitly_shared_items | Nessun accesso implicito alla dispensa originaria |
| `rounds` | id, room_id, revision, settings_snapshot, status | Immutabilità degli input dopo avvio |
| `round_members` | round_id, member_id | Composizione congelata |
| `round_candidates` | id, round_id, recipe_version_id, quote_id?, position | Ordine stabile |
| `votes` | round_id, member_id, candidate_id, value, version | Chiave univoca sul triplo |
| `shopping_lists` | id, owner/room, source_quote_id?, version, status | Autorizzazione per tipo |
| `shopping_items` | id, list_id, origin, requirement_refs, product_id?, quantities, money_snapshot?, checked, version | ID indipendente dalla posizione |
| `shopping_purchases` | id, item_id, actual_quantity?, actual_price?, available_for_plan, operation_id | Acquisto distinto dalla spunta |
| `list_recalculations` | id, list_id, base_list_version, input_snapshot, proposed_quote_id, proposed_diff, expires_at, applied_result? | Proposta immutabile e applicazione idempotente |
| `list_recipe_selections` | list_id, recipe_version_id, target_yield, variant | Base per ricalcolare |

### 19.6 Job e audit

`jobs`: tipo, payload minimo, stato, `run_at`, tentativi, lease, dedupe key, ultimo errore classificato.  
`idempotency_records`: principal, route/operazione, key, payload_hash, stato/risultato, scadenza.  
`audit_events`: attore, azione, risorsa, tempo e differenza necessaria; niente segreti o interi payload alimentari personali nei log.

### 19.7 Indici e integrità

Indici necessari per: proprietario e data modifica; ricette per visibilità/stato; URL canonico per fonte/ambito; tag; ingredienti per revisione; prodotti e mapping; osservazioni per contesto/prodotto/data; job per stato e avvio; membership e voti; liste per proprietario/stanza.

La ricerca testuale può usare le funzioni native PostgreSQL con configurazione italiana. La scelta precisa degli indici si misura sulle query reali; non introdurre subito un motore esterno.

Vincoli: quantità/prezzi non negativi; confezione > 0; finestre temporali ordinate; un solo host per stanza; voto riferito a un membro e candidato dello stesso round; una lista privata non può avere contemporaneamente un accesso pubblico implicito.

### 19.8 Migrazioni

Migrazioni versionate, applicate in staging e verificate prima del deploy. Vietato sincronizzare distruttivamente lo schema di produzione con un comando di sviluppo.

Per cambiamenti con dati esistenti: aggiunta compatibile → backfill idempotente → rilascio del codice che usa il nuovo campo → eventuale rimozione in un deploy successivo.

Backup prima di migrazioni che riscrivono dati. Rollback dell'applicazione separato dal rollback del database; preferire una correzione in avanti quando il ritorno distruggerebbe dati creati dopo la migrazione.

## 20. Contratti API

### 20.1 Convenzioni

Base `/api/v1`; JSON UTF-8; ID opachi; date ISO 8601 UTC. Denaro in centesimi; quantità come stringhe decimali. `null` significa sconosciuto o non applicabile, non zero.

Per dati privati, ricavare il principal dalla sessione, mai da un `userId` controllato dal client. Tutte le mutazioni verificano schema, ownership, stato del dominio e versione.

`expectedVersion` nel body per risorse modificabili. `Idempotency-Key` per creazioni e operazioni con effetti ripetibili. `ETag`/`If-None-Match` per letture soggette a polling.

Risposta errore:

~~~json
{
  "error": {
    "code": "VERSION_CONFLICT",
    "message": "La lista è stata aggiornata. Ricarica le modifiche prima di salvare.",
    "fieldErrors": {},
    "currentVersion": 8,
    "retryable": true,
    "requestId": "request-id"
  }
}
~~~

HTTP: 200/201 successo, 202 job accettato, 204 cancellazione riuscita, 400 formato non leggibile, 401 sessione necessaria, 403 operazione non consentita, 404 risorsa assente/non visibile, 409 conflitto, 410 scaduta, 422 input semanticamente invalido, 429 limite, 503 dipendenza temporaneamente indisponibile.

Un preventivo parziale valido restituisce 200 con coperture, non 500.

### 20.2 Sessione e dati personali

| Metodo e percorso | Contratto essenziale |
|---|---|
| POST `/sessions/guest` | Crea una sessione se assente, altrimenti riusa; imposta cookie |
| GET `/me` | Preferenze, capacità e scadenza; nessun token nel JSON |
| PATCH `/me/preferences` | Preferenze validate e versione |
| GET `/me/export` | Dati personali esportabili |
| DELETE `/me/data` | Conferma esplicita, elimina/revoca dati personali e sessioni secondo policy |
| GET/POST `/pantries` | Elenco privato e creazione |
| GET/PATCH/DELETE `/pantries/:id` | Ownership e versione |
| POST `/pantries/:id/lots` | Quantità o presenza ignota |
| PATCH/DELETE `/pantries/:id/lots/:lotId` | Versione e compatibilità |
| POST `/pantries/:id/inventory-events` | Acquisto/consumo confermato, transazione idempotente |
| PUT/DELETE `/favorites/:recipeId` | Operazioni idempotenti |
| GET/POST `/cooking-records` | Storico e conferma del pasto |
| PUT `/cooking-progress/:recipeVersionId` | Passo e timer; controlli di visibilità |

### 20.3 Catalogo e import

| Metodo e percorso | Contratto essenziale |
|---|---|
| GET `/recipes` | Catalogo generico, filtri non privati e cursore |
| POST `/recipe-search` | Ricerca con pantryId, budget e vincoli privati nel body |
| GET `/recipes/:id` | Versione corrente e contenuti visualizzabili |
| GET `/recipes/:id/versions/:versionId` | Revisione autorizzata |
| POST `/recipes` | Ricetta manuale privata |
| POST `/recipes/:id/versions` | Nuova revisione di una ricetta propria |
| GET `/ingredients/suggest` | Suggerimenti di canonici e ambiguità |
| POST `/recipe-imports` | Batch URL o file normalizzato; 202 e batchId/jobId |
| GET `/recipe-imports/:batchId` | Stato e risultati per input |
| POST `/recipe-imports/:batchId/cancel` | Cancella elementi pendenti |
| PATCH `/recipe-drafts/:id` | Correzioni e versione |
| POST `/recipe-drafts/:id/commit` | Salva la ricetta con capacità derivate |
| DELETE `/recipes/:id` | Eliminazione privata o archiviazione secondo riferimenti |

Gli URL non vengono recuperati da endpoint generici tipo proxy pubblico. Soltanto l'importer qualificato può effettuare il fetch.

### 20.4 Ricerca: input di riferimento

~~~json
{
  "query": "",
  "preset": "pantry",
  "people": 2,
  "filters": {
    "categories": ["primi"],
    "difficulty": ["very_easy", "easy"],
    "maxTotalMinutes": 30,
    "occasionTags": [],
    "requiredEquipmentAvailable": ["hob", "pot"],
    "maxExtraIngredients": 2
  },
  "pantryId": "pantry-id",
  "salesContextId": "context-id",
  "budget": {
    "amountCents": 1200,
    "mode": "total",
    "basis": "missing_purchase",
    "strict": true
  },
  "allowIndicativeResults": true,
  "cursor": null,
  "limit": 24
}
~~~

Il backend usa le restrizioni private salvate, oppure un override esplicito validato nel body. Non considerare l'assenza del campo come autorizzazione a rimuovere i vincoli già applicabili.

La risposta contiene risultati, motivazioni strutturate, conteggi/limiti di extra, stime/quote, cursore, filtri applicati e blocchi di risultati indicativi separati. Un cursore lega ricerca, ordinamento e versione del dataset; se questi cambiano, la paginazione riparte.

### 20.5 Negozi e prezzi

| Metodo e percorso | Contratto essenziale |
|---|---|
| GET `/sales-contexts` | Ricerca supportata per comune/CAP/nome; coordinate facoltative |
| GET `/sales-contexts/:id` | Canale, origine dati e copertura disponibile |
| POST `/sales-contexts/manual` | Contesto privato dell'utente |
| GET `/sales-contexts/:id/suggestions` | Fino a 12 prodotti con un prezzo che contengono le parole cercate, anche non alimentari: per aggiungerli a mano a una lista |
| GET `/sales-contexts/:id/departments` | Quanti cibi con un prezzo ha il negozio, reparto per reparto; solo prodotti abbinati a un alimento |
| GET `/sales-contexts/:id/products` | Gli stessi cibi, 20 alla volta (`department`, `q`, `cursor`), con il totale; un negozio non visibile risponde 404 |
| GET `/products` | Prodotti compatibili filtrati per ingrediente/contesto |
| POST `/price-observations/manual` | Prezzo privato con productId accessibile oppure newProduct, confezione, contesto e data; crea prodotto/abbinamento privati e osservazione in una transazione |
| POST `/quotes` | Calcolo con snapshot, nessun accesso live obbligatorio ai provider |
| GET `/quotes/:id` | Snapshot autorizzato immutabile |
| POST `/quotes/:id/recalculate` | Nuovo quoteId, confronto con il precedente |

### 20.6 Preventivo: input di riferimento

~~~json
{
  "recipes": [
    {
      "recipeVersionId": "version-id",
      "targetYield": { "kind": "servings", "value": "2" },
      "selectedAlternativeIds": [],
      "selectedOptionalIngredientIds": []
    }
  ],
  "pantryId": "pantry-id",
  "expectedPantryVersion": 4,
  "salesContextId": "context-id",
  "loyaltyEligibility": false,
  "productOverrides": [],
  "sufficiencyConfirmations": [],
  "budget": {
    "amountCents": 1000,
    "mode": "total",
    "basis": "missing_purchase",
    "strict": true
  }
}
~~~

Il body non accetta prezzi finali autoritativi, permessi della fonte o proprietà dell'utente. Gli override sono ID di prodotti accessibili, non importi arbitrari; un prezzo personale passa dal relativo endpoint.

Risposta abbreviata, collegata alla fixture della sezione 25:

~~~json
{
  "quoteId": "quote-id",
  "engineVersion": "1",
  "dataMode": "demo",
  "context": {
    "salesContextId": "demo-context",
    "channel": "physical",
    "currency": "EUR"
  },
  "costs": {
    "consumption": {
      "totalCents": 552,
      "estimatedTotalCents": 552,
      "knownSubtotalCents": 552,
      "coverage": "complete",
      "quality": "demo",
      "freshness": "fresh"
    },
    "fullPurchase": {
      "totalCents": 1070,
      "estimatedTotalCents": 1070,
      "knownSubtotalCents": 1070,
      "coverage": "complete",
      "quality": "demo",
      "freshness": "fresh"
    },
    "missingPurchase": {
      "totalCents": 680,
      "estimatedTotalCents": 680,
      "knownSubtotalCents": 680,
      "coverage": "complete",
      "quality": "demo",
      "freshness": "fresh"
    }
  },
  "budget": {
    "basis": "missing_purchase",
    "amountCents": 1000,
    "status": "within",
    "evaluationMode": "demo"
  },
  "requirements": [],
  "purchaseLines": [],
  "unresolvedRequirements": [],
  "assumptions": [],
  "availability": "unknown"
}
~~~

`requirements` e `purchaseLines` sono omessi soltanto in questo esempio abbreviato; una risposta reale include tutte le righe. Le quantità sono stringhe; le righe indicano almeno ID requisito, richiesto/allocato/mancante, prodotto, confezione, quantità da acquistare, observationId, prezzo e fonte.

Uno stato `within` in modalità demo indica un test del motore e deve essere visivamente accompagnato dalla modalità demo. Il dataset demo non viene mescolato ai risultati reali.

### 20.7 Stanze e liste

| Metodo e percorso | Contratto essenziale |
|---|---|
| POST `/rooms` | Impostazioni iniziali; crea host e invito |
| POST `/rooms/:id/join` | Token nel body, nome e conferma; membership |
| GET `/rooms/:id` | Stato, versione e soli dati condivisibili |
| GET `/rooms/:id/candidates/:candidateId` | Revisione ricetta e preventivo condivisi; autorizzazione contestuale, nessuna apertura del catalogo privato |
| PATCH `/rooms/:id/settings` | Host; expectedVersion; invalida round se necessario |
| PUT `/rooms/:id/me/constraints` | Vincoli propri; invalida immediatamente un round incompatibile |
| DELETE `/rooms/:id/members/:memberId` | Host oppure abbandono del proprio membro |
| POST `/rooms/:id/invites/rotate` | Host; revoca vecchi inviti |
| POST `/rooms/:id/rounds` | Host; congela membri, filtri e candidati |
| PUT `/rounds/:roundId/votes/:candidateId` | Voto del membro autenticato; value ed expectedVoteVersion, 0 per il primo voto |
| POST `/rooms/:id/choose` | Host; roundId, candidateId, quoteId e versione |
| POST `/rooms/:id/close` | Host; chiude mutazioni |
| GET/POST `/shopping-lists` | Elenco autorizzato e creazione da ricette/quote |
| GET `/shopping-lists/:id` | Snapshot corrente e versione |
| POST `/shopping-lists/:id/items` | Riga manuale |
| PATCH `/shopping-lists/:id/items/:itemId` | Modifiche consentite e versione |
| PUT `/shopping-lists/:id/items/:itemId/check` | Stato esplicito checked |
| POST `/shopping-lists/:id/recalculate` | Crea recalculationId server con preview, versioni e scadenza |
| POST `/shopping-lists/:id/apply-recalculation` | Conferma di recalculationId con expectedVersion; non accetta totali autoritativi dal client |
| POST `/shopping-lists/:id/purchases` | Quantità/prezzo effettivo facoltativo, idempotente |
| POST `/shopping-lists/:id/copy-private` | Copia autorizzata, senza condividere ulteriori dati |
| DELETE `/shopping-lists/:id` | Proprietario/host e regola di cancellazione |

### 20.8 Contratto degli adapter

`RecipeProvider` espone capacità, validazione URL, recupero consentito, estrazione e normalizzazione in bozza. Non scrive direttamente ricette pubbliche.

`PriceProvider` espone capacità, contesti disponibili, prodotti recuperabili, osservazioni e gestione delle condizioni. Non calcola il budget personale.

Ogni risultato include provider/versione, provenienza, data e limiti. Un adapter può restituire `unsupported`, `partial` o `unavailable` senza far fallire l'intero dominio.

Gli adapter usano un client di rete condiviso e protetto. Non incorporano credenziali nel payload di un job o in codice del frontend.


## 21. Stato del frontend e concorrenza

### 21.1 Componenti principali

| Componente | Dati e responsabilità |
|---|---|
| `SearchContextBar` | Persone, dispensa, contesto e budget applicati |
| `FilterPanel` | Modifica locale dei filtri e applicazione esplicita su mobile |
| `RecipeCard` | Presentazione del candidato, senza calcoli economici propri |
| `IngredientRequirementRow` | Stato quantitativo e azioni di conferma |
| `CostSummary` | Tre metriche e stati di copertura |
| `ProductChoiceDialog` | Candidati compatibili e ricalcolo dopo selezione |
| `PantryEditor` | Lotti, quantità e versioni |
| `ImportReview` | Bozze, ambiguità e salvataggio |
| `RoomLobby`, `VotingDeck`, `RoomResult` | Stati della stanza |
| `ShoppingList` | Righe stabili e mutazioni autorizzate |
| `CookingSteps`, `CookingTimer` | Passi, istanti e ripresa |
| `DataProvenance` | Fonte, data, canale e qualità leggibili |
| `EmptyState`, `ErrorState` | Recupero coerente tra le pagine |

Nessun componente deve ricostruire il totale usando soltanto i prezzi visibili nella pagina. Il server restituisce il risultato del motore; una preview locale eventuale usa le medesime funzioni pure e rimane non autoritativa.

### 21.2 Cache e dipendenze

Chiavi cache includono almeno principal/ambito, filtri, ricetta/revisione, dispensa/versione e contesto quando rilevanti. Non riutilizzare dati personali tra sessioni.

Mutazione dispensa → invalidazione della dispensa e dei risultati che la usano. Mutazione contesto o persone → invalidazione delle stime correnti. Un vecchio quoteId resta disponibile come snapshot, senza diventare il risultato del contesto nuovo.

Logout/cancellazione sessione → cancellazione delle cache private. Nuovo round → scarto delle risposte tardive riferite al round precedente.

### 21.3 Aggiornamenti ottimistici

Ammessi per preferiti e spunte, con rollback e indicazione di errore. Per quantità di dispensa, impostazioni gruppo e scelta finale attendere la conferma autorevole oppure mostrare chiaramente lo stato pendente.

Un voto pendente non viene contato localmente come accordo definitivo. I messaggi di successo non precedono la risposta del server.

### 21.4 Versioni

Per una modifica usare un confronto atomico equivalente a:

~~~text
UPDATE risorsa
SET ..., version = version + 1
WHERE id = richiesto AND version = expectedVersion AND autorizzazione_valida
~~~

Zero righe aggiornate richiede distinguere conflitto da risorsa non autorizzata, senza rivelare dati privati.

Liste e lotti usano versioni per riga quando possibile; le modifiche strutturali usano anche la versione del contenitore. Non bloccare l'intera lista perché due membri spuntano righe diverse.

Per la stessa riga, operazioni duplicate con il medesimo stato desiderato possono restituire successo senza incremento inutile. Modifiche incompatibili restituiscono 409 e il client ricarica lo stato.

I voti confrontano `expectedVoteVersion` del solo voto membro/candidato, non la versione globale della stanza. Il server verifica inoltre round corrente e votabile, membership inclusa e candidato appartenente al round. La revisione aggregata per il polling può aumentare senza invalidare gli altri voti concorrenti.

### 21.5 Idempotenza

Chiave univoca per principal + operazione + `Idempotency-Key`. Il server registra hash del payload e risultato.

Stessa chiave/stesso payload: medesimo risultato. Stessa chiave/payload diverso: 409. Default di conservazione: 24 ore; gli eventi inventario mantengono anche `operation_id` univoco a lungo termine per impedire duplicazioni oltre la finestra HTTP.

La transazione che produce l'effetto registra anche l'identità dell'operazione. Un timeout dopo il commit non deve causare una seconda creazione o consumo al retry.

### 21.6 Autorità del backend

Mai fidarsi di `isHost`, `isAdmin`, `priceCents` finale, `ownerId` o `permissions` inviati dal browser. Il server ricava questi dati o li valida attraverso il flusso appropriato.

Una versione corrente non autorizza a leggere una risorsa privata. Un token di invito non autorizza a modificare i vincoli dell'host.

## 22. Job, cache e manutenzione dei provider

### 22.1 Attività asincrone

Import batch, recupero prezzi, aggiornamento cataloghi e pulizia dati usano job persistenti nel database. R1 ha un worker; non serve Redis.

Stati: `queued / running / succeeded / failed / cancelled`. Un batch aggrega gli stati degli elementi senza perdere risultati parziali.

Claim in transazione breve con blocco di riga e lease. Chiamata esterna fuori dalla transazione. Un job con lease scaduta può essere ripreso; l'esecuzione deve essere trattata come “almeno una volta”.

### 22.2 Dedupe e recupero

La chiave di deduplica include tipo lavoro, provider, contesto, insieme/versione dei prodotti e finestra di aggiornamento. Due utenti che chiedono lo stesso refresh non devono creare due browser identici.

Lease iniziale proposta: 60 secondi con rinnovo ogni 20 secondi per attività lunghe. Timeout di rete separati e inferiori al timeout del job. Un crash dopo la lettura del provider non deve duplicare l'osservazione o una ricetta approvata.

La scrittura di un risultato e l'aggiornamento dello stato del job devono essere coerenti e ripetibili.

### 22.3 Retry

Default massimo 3 tentativi per errori temporanei di rete, timeout e 5xx, con backoff e jitter. Per 429 rispettare `Retry-After` e i limiti concordati del provider.

401/403, CAPTCHA, policy cambiata o parser incompatibile portano il job a un errore classificato e il provider a stato degradato/disabilitato secondo il caso. Non eseguire retry aggressivi né ricercare accessi alternativi per aggirare un blocco.

### 22.4 Politica di aggiornamento

Default: aggiornamento giornaliero dei contesti/prodotti attivi, con orario distribuito e limiti per dominio. Un preventivo che trova dati vecchi può accodare un refresh deduplicato, ma restituisce subito lo stato disponibile.

Un aggiornamento non estende la validità di una promozione oltre la sua scadenza. Le selezioni commerciali non note vengono conservate come non applicabili.

Non scaricare ogni giorno l'intero catalogo nazionale se il rilascio usa pochi prodotti in una zona. La granularità dipende dalle capacità consentite del provider e deve essere documentata.

### 22.5 Cache

Cache prezzi corrente indicizzata da provider + contesto + prodotto + condizioni. Mai soltanto da nome o barcode.

La cache HTTP del catalogo pubblico può essere condivisa. Endpoint con dispense, vincoli e preventivi privati richiedono `private/no-store` dove appropriato. Nessuna cache pubblica deve restituire dati di un altro utente.

Cache in memoria opzionale nel singolo processo, con limiti e TTL; PostgreSQL rimane la fonte autorevole. Non introdurre cache distribuita prima che una misura mostri il bisogno.

### 22.6 Strumenti operatore R1

Comandi di amministrazione eseguibili nell'ambiente controllato del server:

- Verifica e attivazione di una fonte.
- Importazione di catalogo pubblico autorizzato.
- Revisione di ingredienti/mapping.
- Avvio refresh di un contesto.
- Consultazione degli errori e retry selettivo.
- Disabilitazione del provider.
- Esportazione di un riepilogo di copertura senza dati privati.

Non esporre questi comandi tramite una route nascosta e senza autenticazione. Il futuro pannello web deve utilizzare autentici ruoli operatore.

## 23. Sicurezza e riservatezza

### 23.1 Sessioni ospiti

Token opaco casuale con almeno 256 bit di entropia nel cookie `HttpOnly; Secure; SameSite=Lax`. Nel database conservare un hash del token, non il token in chiaro.

Default: 90 giorni di inattività. Aggiornare l'attività al massimo una volta al giorno, evitando scritture su ogni polling. Rinnovo del cookie e scadenza server devono essere coerenti.

La sessione ospite viene creata al primo salvataggio/ingresso in gruppo, non necessariamente per una lettura pubblica. Il token non compare nel localStorage né nelle URL.

La perdita del cookie non cancella istantaneamente i dati sul server, ma ne può far perdere l'accesso fino alla cancellazione automatica. Questa limitazione deve essere comunicata senza promettere un recupero non implementato.

### 23.2 Autorizzazione e inviti

Verifica di ownership/membership in ogni query privata. I link d'invito hanno almeno 128 bit di entropia, hash server, scadenza e revoca. Il frammento dell'URL viene scambiato via POST e rimosso dalla barra.

Una richiesta con ID valido ma senza accesso non deve rivelare titolo della lista, ingredienti, nomi dei membri o esistenza della dispensa. Per risorse private usare 404 dove necessario.

Le pagine di invito non caricano analytics di terze parti. Configurare una Referrer-Policy restrittiva; non loggare token o URL completi contenenti materiale sensibile.

### 23.3 URL remoti e SSRF

L'importazione di URL è un confine di fiducia e richiede un client di fetch controllato, seguendo il principio di allowlist e validazione delle destinazioni discusso da OWASP [S13].

R1 accetta solo HTTPS, host abilitati esatti, porte consentite e nessuna credenziale nell'URL. Niente IP letterali. Bloccare loopback, reti private, link-local, destinazioni metadata cloud e indirizzi riservati, inclusi IPv6 e rappresentazioni mappate.

Ogni redirect viene nuovamente validato; massimo 3. La connessione usa l'indirizzo DNS validato con verifica TLS corretta, evitando una seconda risoluzione incontrollata. Configurare restrizioni di uscita di rete anche nell'ambiente di esecuzione.

Default: timeout 10 secondi per singolo fetch, 5 MB massimi dopo decompressione e tipi MIME ammessi. Gli adapter possono avere limiti più stretti. Download di immagini e risorse browser seguono lo stesso perimetro.

Non utilizzare la sessione dell'utente per visitare il sito sorgente; non eseguire JavaScript importato nel processo applicativo. Un eventuale browser adapter gira isolato e limita richieste secondarie.

### 23.4 Input e rendering

Validare tutti gli input con schema. Query SQL parametrizzate; nomi di ordinamento selezionati da enum. Rendere testi importati come testo o struttura consentita, senza HTML remoto arbitrario.

Limiti di riferimento: titolo 160 caratteri, nota personale 2.000, nome stanza 80, nome partecipante 40, URL 2.048. Escape dell'output, controllo tipi di upload e rifiuto di archivi/script non supportati.

Contenuto remoto o testo riconosciuto da una foto non viene trattato come istruzione per un modello o per il backend. Le future funzioni AI devono ricevere dati delimitati, senza poteri di amministrazione o acquisto.

### 23.5 CSRF, intestazioni e segreti

Mutazioni con cookie richiedono verifica di origine e protezione CSRF appropriata. SameSite non sostituisce la verifica dei percorsi applicabili. CORS limitato alle origini previste; preferire frontend e API sotto la stessa origine.

TLS in produzione, Content-Security-Policy compatibile con le immagini autorizzate, protezione contro embedding non previsto e configurazione sicura degli upload.

Chiavi provider, accessi DB e credenziali email solo nell'ambiente server o secret manager scelto dal deploy. Mai variabili `VITE_*` per segreti: il codice client è distribuito al browser.

### 23.6 Limitazione degli abusi

Default configurabili, misurati e documentati:

| Azione | Limite iniziale |
|---|---|
| Ricerca | 60 richieste/minuto per sessione; controllo IP più ampio |
| Creazione stanze | 10/ora per principal |
| Import URL | 20 URL/batch, 40/ora per principal |
| Import file | 5 MB, 100 ricette, nel limite personale |
| Preventivi | 60/minuto per principal |
| Voti | 120/minuto per membro; aggiornamenti idempotenti |
| Upload futuri | Dimensioni e frequenza specifiche per tipo |

Gli IP condivisi di università o case non devono essere l'unica identità del limite. Le soglie sono una base operativa, non una garanzia contro ogni abuso. Rispondere 429 con indicazioni di retry.

### 23.7 Minimizzazione e cancellazione

Non richiedere nome reale, età, contatti, indirizzo preciso o numero di tessera per scegliere una ricetta. Coordinate usate per una ricerca non vengono archiviate come cronologia personale; conservare il contesto scelto.

Le restrizioni alimentari personali rimangono private e non entrano nei log. La stanza usa soltanto l'aggregato necessario, con informativa comprensibile all'ingresso.

Default di conservazione:

| Dati | Regola proposta |
|---|---|
| Sessioni/dati ospiti | Scadenza dopo 90 giorni di inattività; eliminazione nel successivo job giornaliero |
| Stanze | Mutabili per 72 ore; poi sola lettura per membri fino a 7 giorni dalla scadenza, quindi rimozione |
| Token invito | Non validi dopo scadenza/revoca; eliminati con la stanza |
| Preventivi non collegati | 30 giorni |
| Quote collegati a liste | Conservati come snapshot nella durata della lista/ospite |
| Payload grezzi import | Massimo 7 giorni e soltanto se consentiti dalla fonte |
| Log tecnici | 14 giorni; senza contenuti privati |
| Backup | Retention iniziale 30 giorni, accesso ristretto |
| Prezzi e contenuti di provider | Policy specifica e limiti della fonte; snapshot minimi quando necessari |

La cancellazione personale rimuove o anonimizza i riferimenti condivisi necessari senza distruggere le liste di altri. Se l'host cancella i propri dati, la stanza viene chiusa; gli altri non acquisiscono automaticamente il ruolo host.

I backup non sono immediatamente riscrivibili per ogni cancellazione: la policy pubblicata deve indicarne la scadenza. Un ripristino deve riapplicare gli eventi di cancellazione ancora rilevanti.

Le condizioni di uso e l'informativa effettiva del sito vanno completate in base al deploy, ai servizi scelti e al trattamento reale, prima di un rilascio pubblico. Non copiare documenti di altri servizi.

## 24. Errori, prestazioni e operatività

### 24.1 Matrice dei guasti

| Guasto | Comportamento |
|---|---|
| Fonte ricette non disponibile | Import in errore recuperabile; bozze già prodotte conservate |
| Parser cambiato | Fonte degradata, elementi da revisionare, nessuna pubblicazione automatica |
| Provider prezzi non disponibile | Catalogo e dispensa funzionano; date/stato prezzi visibili |
| Prodotto senza prezzo | Riga irrisolta e budget unknown quando necessario |
| Negozio senza copertura | Possibilità di scegliere altro contesto o inserire prezzi manuali |
| Dati di unità incompatibili | Nessuna conversione inventata; richiesta di revisione |
| Cookie perso | Nuova sessione; messaggio sui dati non recuperabili automaticamente |
| Host offline | Stato stanza conservato; nessun trasferimento implicito di poteri |
| Rete interrotta durante voto | Voto pendente o errore; retry idempotente |
| Conflitto su dispensa | 409; ricarica e nuovo riepilogo di consumo |
| Worker terminato | Recupero del job tramite lease; scritture idempotenti |
| Fonte con permessi revocati | Bloccare le capacità interessate e le relative esposizioni; mantenere solo ciò che è ancora consentito |

Un provider disabilitato per guasto tecnico non implica automaticamente che tutte le ricette precedentemente utilizzabili diventino vietate. Lo stato operativo e i permessi di contenuto sono assi distinti.

### 24.2 Obiettivi di prestazione

Obiettivi iniziali da misurare su staging, non prestazioni già ottenute:

| Operazione | Target |
|---|---|
| Prima schermata utile | Entro 2,5 s in una prova mobile documentata |
| Ricerca senza fetch esterni | p95 entro 1,5 s nel catalogo iniziale |
| Preventivo fino a 40 gruppi | p95 entro 1 s con dati già disponibili |
| Mutazioni di lista/voto | p95 entro 500 ms lato API in condizioni normali |
| Visibilità di un voto remoto | Entro 5 s con polling e rete normale |
| Interazione durante caricamenti | Input utilizzabili; nessun blocco dell'intera pagina |

Specificare ambiente, dataset e carico della prova. Non “dimostrare” il target su array mock in browser se il percorso reale usa DB e autorizzazioni.

Caricare immagini con dimensioni dichiarate e formati opportuni; lazy loading sotto la prima schermata; code splitting delle aree gruppi/import/cucina; evitare di inviare istruzioni complete nel payload di una griglia.

### 24.3 Osservabilità

Log strutturati con requestId, durata, route, codice esito, provider/job e classe di errore. Redazione di cookie, token, query private, ingredienti personali e payload importati.

Metriche utili: import riusciti/parziali, righe da normalizzare, mapping irrisolti, età prezzi, copertura dei preventivi, provider in errore, durata ricerche, conflitti, coda job e fallimenti di autorizzazione.

Nessun servizio di analytics esterno è necessario in R1. Se aggiunto successivamente, configurazione e informazioni agli utenti devono riflettere il funzionamento reale.

### 24.4 Deployment di riferimento

Frontend buildato e API sotto la stessa origine; reverse proxy con TLS; processo worker; PostgreSQL persistente. Possibile deployment su un server con container o servizi equivalenti, senza vincolo a un provider commerciale.

Il backend non è un frontend statico: hosting soltanto di file non completa import, prezzi, dati condivisi e autorizzazioni. Un deploy che mostra solo la UI deve essere marcato come demo.

Runtime Node LTS compatibile con le dipendenze selezionate. Build riproducibile con lockfile; health check separato dalla readiness del DB. Il fallimento di un provider esterno non deve far fallire la liveness dell'app.

### 24.5 Configurazione

Variabili previste, senza valori segreti nel repository:

~~~text
APP_ORIGIN
NODE_ENV
PORT
DATABASE_URL
SESSION_COOKIE_NAME
SESSION_IDLE_DAYS
ROOM_TTL_HOURS
ROOM_MAX_MEMBERS
PRICE_MAX_AGE_HOURS
QUOTE_RECHECK_MINUTES
IMPORT_MAX_URLS
IMPORT_MAX_BYTES
PROVIDER_REFRESH_ENABLED
DEMO_MODE
LOG_LEVEL
~~~

Le chiavi per provider sono aggiunte solo quando la rispettiva integrazione ne richiede una. Ogni variabile deve avere default di sviluppo, regola di validazione e comportamento in assenza.

In produzione con `DEMO_MODE=false` il provider demo non può essere usato come fallback. In un ambiente demo la modalità è visibile in header, preventivi ed esportazioni.

### 24.6 Backup e ripristino

Backup giornaliero del database con retention iniziale di 30 giorni e copia fuori dal volume principale. Allegati autorizzati eventualmente archiviati hanno una policy coerente; non richiedere object storage finché non servono upload persistenti.

Prima del rilascio pubblico eseguire una prova di ripristino in ambiente separato. Obiettivi iniziali proposti: perdita massima teorica di 24 ore in caso di disastro con backup giornaliero e ripristino entro una finestra operativa di 4 ore. Sono obiettivi da validare per il deploy scelto, non promesse agli utenti.

### 24.7 Rilascio e rollback

Ambienti sviluppo/test/staging/produzione con database separati. Fixtures sintetiche soltanto nei primi tre o in un sito demo esplicito.

Feature flag per singolo provider e per R2. Un adapter può essere disabilitato senza rilasciare una nuova UI. Per ogni rilascio conservare build/versione motore e migrazioni applicate.

In caso di errore economico: disabilitare le stime coinvolte, conservare snapshot per diagnosi e marcare come da ricalcolare i preventivi interessati. Non riscrivere retroattivamente importi già mostrati senza traccia.


## 25. Fixture numeriche e dati dimostrativi

Tutti i prezzi di questa sezione sono **inventati per verificare il software**. Non sono offerte attuali di un negozio. Il contesto si chiama “Negozio Demo” e non usa indirizzo o logo di un'attività reale.

### 25.1 Fixture A: quattro righe quantitative

La fixture contiene soltanto quattro ingredienti; serve al test aritmetico e non è una ricetta completa. Condimenti o altri ingredienti non sono implicitamente gratis: non fanno parte di questo dataset di prova.

| Ingrediente | Richiesto per 2 | Confezione | Prezzo confezione | Valore consumato |
|---|---:|---:|---:|---:|
| Pasta | 200 g | 500 g | 1,20 € | 0,48 € |
| Guanciale | 150 g | 150 g | 3,00 € | 3,00 € |
| Uova | 2 pezzi | 6 pezzi | 2,70 € | 0,90 € |
| Pecorino | 60 g | 200 g | 3,80 € | 1,14 € |
| **Totale** | | | **10,70 € da zero** | **5,52 €** |

Con pasta e uova confermate sufficienti: `missingPurchaseCost = 680` centesimi. Costo consumato per persona: 2,76 €.

Per 4 persone senza dispensa: pasta 400 g → una confezione; guanciale 300 g → due; uova 4 → una; pecorino 120 g → una. **Spesa 13,70 €**, non 21,40 €. Valore consumato 11,04 €.

Con budget totale 10 €: per due persone da zero `over`, con pasta/uova sufficienti `within`, con prezzo del guanciale mancante e subtotale ammissibile sotto 10 € `unknown`.

### 25.2 Fixture B: formato più conveniente

Prodotti compatibili: 500 g a 1,20 €; 1 kg a 2,00 €.

| Fabbisogno mancante | Scelta R1 | Esborso |
|---:|---|---:|
| 300 g | 1 × 500 g | 1,20 € |
| 750 g | 1 × 1 kg | 2,00 € |
| 1.100 g | 3 × 500 g | 3,60 € |

Per 1.100 g, una combinazione 1 kg + 500 g costerebbe 3,20 €, ma **non viene esplorata dal solver R1 a formato singolo**. Il test deve preservare il limite dichiarato e non far apparire “minimo assoluto”. R2 può migliorare questo caso con un algoritmo dedicato.

### 25.3 Fixture C: lista aggregata

Due ricette richiedono 200 g di pasta ciascuna; in dispensa ci sono 50 g.

Fabbisogno aggregato 400 g, dispensa allocata 50 g, mancante 350 g, acquisto una confezione da 500 g a 1,20 €. Non due confezioni da 1,20 €.

L'avanzo dell'acquisto è 150 g. La disponibilità originaria non viene sottratta due volte.

### 25.4 Fixture D: incertezza

Budget 10 €; righe determinate fresche per 8 €; un ingrediente senza prezzo: totale nullo, subtotale 8 €, budget unknown.

Se le righe determinate fresche ammontano a 12 €, il budget è già over anche senza il prezzo restante. Se quei 12 € derivano soltanto da osservazioni vecchie non ammissibili, l'esito attuale è unknown.

Dispensa: due mancanti certi e tre gruppi con quantità ignota. `extraMin=2`, `extraMax=5`. Limite 2 → incerto; limite 1 → superato; limite 5 → rispettato rispetto al numero di extra, pur restando possibili incertezze economiche.

### 25.5 Fixture E: requisiti restrittivi

Fabbisogno: 200 ml di latte intero e 200 ml di latte generico. Dispensa: 200 ml intero, 200 ml scremato; il generico ammette entrambi.

Allocare prima 200 ml intero al requisito specifico, poi 200 ml scremato al generico. Nessun acquisto. L'allocazione inversa non deve creare un falso mancante.

### 25.6 Fixture F: gruppo

Tre membri inclusi: A, B, C.

| Voti | Esito |
|---|---|
| sì, sì, assente | In attesa; non selezionabile |
| sì, sì, sì | Accordo unanime; selezionabile |
| sì, forse, forse | Compromesso; selezionabile |
| forse, forse, forse | Indecisione; non selezionabile |
| sì, no, sì | Non condivisa da tutti; non selezionabile |
| no, assente, sì | Veto già presente e un voto mancante; non selezionabile |

Una preferenza generale modificata fuori dalla stanza non cambia il round. Un vincolo rigido aggiornato esplicitamente nella stanza lo invalida.

### 25.7 Seed iniziale

Il seed di sviluppo deve includere almeno:

- 12 ricette sintetiche/originali distribuite tra categorie e difficoltà.
- Una ricetta con riposo lungo e poco lavoro attivo.
- Una ricetta a resa in pezzi, una con resa ignota.
- Quantità frazionarie, q.b., intervalli, opzionali e alternative.
- Ingredienti ripetuti in sezioni diverse.
- Due negozi demo con prezzi diversi per lo stesso prodotto.
- Formati diversi, prodotto esaurito, prezzo assente, promozione scaduta e tessera richiesta.
- Dispensa nota, parziale e ignota.
- Una stanza con voti incompleti e una con compromesso.
- Due principal per verificare isolamento e autorizzazioni.

L'obiettivo di contenuto reale iniziale di 30–50 ricette revisionate è distinto dalle 12 fixture tecniche. Non riutilizzare immagini o testi di terzi senza una base adeguata.

## 26. Criteri di accettazione e verifiche

### 26.1 Mappa dei requisiti

| Requisiti | Area | Milestone | Verifiche |
|---|---|---|---|
| FR-01, FR-02, FR-10 | Identità, React, sito e documentazione | M0, M6 | AC-01, AC-02, AC-57 |
| FR-03, FR-19 | Scelta individuale e preset | M4 | AC-03, AC-28–AC-31 |
| FR-04, FR-11, FR-12 | Catalogo e import | M1, M2 | AC-04–AC-10 |
| FR-05, FR-13, FR-17 | Ingredienti e costi | M3 | AC-11–AC-23 |
| FR-06, FR-15, FR-16 | Contesti e prezzi | M3, M6 | AC-24–AC-27, AC-51 |
| FR-07 | Categorie, difficoltà e occasioni | M1, M4 | AC-03, AC-30 |
| FR-08, FR-18 | Budget | M3, M4 | AC-18–AC-22, AC-31 |
| FR-09, FR-14 | Dispensa e pochi extra | M3, M4 | AC-11, AC-12, AC-16, AC-28, AC-29 |
| FR-20 | Gruppi | M5 | AC-36–AC-44 |
| FR-21 | Liste | M4, M5 | AC-17, AC-32–AC-35 |
| FR-22, FR-23 | Cucina e salvataggi | M4 | AC-45–AC-47 |
| FR-24–FR-31 | Estensioni successive | M7 | AC-R2-01–AC-R2-08 |
| Requisiti trasversali | Sicurezza, dati, operatività | M0–M6 | AC-48–AC-58 |

I test che richiedono un provider vero sono separati dai test deterministici. Un CI verde con provider fake non dimostra l'integrazione commerciale.

### 26.2 Casi di accettazione R1

| ID | Scenario e risultato osservabile | Verifica |
|---|---|---|
| AC-01 | Home e flussi principali utilizzabili a 320/390/768/1440 px, senza installazione o login obbligatorio | Browser e controllo manuale |
| AC-02 | Refresh diretto di una route valida funziona; route inesistente mostra 404; back conserva filtri non privati | E2E |
| AC-03 | Categoria + difficoltà + occasione + tempo si combinano; i preset modificano gli stessi filtri | Integrazione e E2E |
| AC-04 | Ricetta manuale salvata dal principal A resta invisibile a B | Integrazione API |
| AC-05 | JSON-LD con array/@graph e HowToSection produce ingredienti/passi nell'ordine corretto | Unit test con fixture |
| AC-06 | Resa “12 biscotti” rimane in pezzi e non diventa 12 persone | Unit test |
| AC-07 | Batch con 3 URL riusciti e 2 falliti conserva i 3 risultati e permette retry selettivo | Integrazione |
| AC-08 | Import ripetuto dello stesso URL/ambito non crea duplicati; revisione nuova non riscrive quote vecchi | Integrazione DB |
| AC-09 | Fonte senza capacità di pubblicare immagini o istruzioni non le espone nel payload pubblico | Test di contratto |
| AC-10 | Fonte bloccata mostra alternativa manuale; nessun tentativo di aggiramento è avviato | Test adapter |
| AC-11 | 50 g disponibili su 200 g richiesti producono 150 g mancanti e un extra | Unit test |
| AC-12 | Quantità ignota non viene considerata sufficiente; conferma legata al fabbisogno si invalida se cresce | Unit e E2E |
| AC-13 | 200 ml non coprono 200 g senza conversione specifica | Unit test |
| AC-14 | Prodotto sgocciolato usa quantità utilizzabile; crudo/cotto e varianti incompatibili non vengono confusi | Unit test |
| AC-15 | q.b. resta irrisolto o confermato; non diventa zero; alternative selezionate una sola volta | Unit test |
| AC-16 | Requisiti restrittivi allocati prima dei generici; lotti non usati due volte | Fixture E |
| AC-17 | Due ricette condividono confezioni e dispensa come nella fixture C | Unit e integrazione |
| AC-18 | Fixture A: 5,52 € consumo, 10,70 € da zero, 6,80 € con dispensa sufficiente | Unit test |
| AC-19 | Fixture A per 4: spesa 13,70 €, non raddoppio lineare della spesa per 2 | Unit test |
| AC-20 | 300/750/1.100 g scelgono rispettivamente 1,20/2,00/3,60 € nel solver R1 | Fixture B |
| AC-21 | Prezzo mancante produce unknown; subtotale fresco già sopra budget produce over; vecchio subtotale non prova over | Fixture D |
| AC-22 | Budget a persona convertito una sola volta; budget zero ammesso con scorte confermate | Unit test |
| AC-23 | Somma delle righe visualizzate coincide con totale arrotondato; nessun errore float/valore negativo | Unit e proprietà numeriche |
| AC-24 | Stesso prodotto in due contesti non condivide erroneamente il prezzo; cambiare contesto ricalcola | Integrazione |
| AC-25 | Sconto tessera senza idoneità, offerta scaduta e promo non modellata non riducono il totale | Unit test |
| AC-26 | Peso variabile non determinato rimane indicativo e non dimostra within rigoroso in R1 | Unit test |
| AC-27 | Prezzo manuale di prodotto nuovo crea prodotto/contesto privati e osservazione atomica; nessun accesso di B | Integrazione API |
| AC-28 | ExtraMin/extraMax determinano limite rispettato, superato o incerto senza doppio conteggio | Fixture D |
| AC-29 | “Massimo zero extra” non ammette quantità ignote non confermate | E2E |
| AC-30 | Tempo/difficoltà ignoti non passano filtri rigidi; variante compatibile di un gruppo alternativo non viene esclusa per il ramo non scelto | Unit e integrazione |
| AC-31 | Sorprendimi rispetta filtri e budget, evita ripetizioni finché possibile, non rilassa vincoli | Unit e E2E |
| AC-32 | Retry checked=true mantiene la spunta; due righe differenti possono essere spuntate in parallelo | Integrazione multi-client |
| AC-33 | Ricalcolo conserva righe manuali/acquisti; apply usa recalculationId server, rifiuta preview scaduta o alterata | Integrazione |
| AC-34 | Consumo o aggiunta scorte con stessa operationId avviene una sola volta anche dopo retry | Integrazione DB |
| AC-35 | Lista condivisa non espone dispensa o prezzi privati non inclusi nello snapshot | Test autorizzazioni |
| AC-36 | Invitato entra senza account; il token non gli attribuisce il ruolo host | E2E con browser separati |
| AC-37 | Due sì e un assente non producono accordo; categorie del voto rispettano fixture F | Unit test |
| AC-38 | Voti simultanei di membri diversi non confliggono sulla versione globale; retry non duplica | Integrazione |
| AC-39 | Cambio di vincolo rigido nella stanza invalida round/scelta; preferenze esterne non cambiano la stanza implicitamente | Integrazione |
| AC-40 | Nuovo membro attende un round nuovo; disconnessione non cambia quorum; uscita host chiude la stanza | E2E |
| AC-41 | Conferma con prezzo cambiato restituisce QUOTE_CHANGED, non sceglie in silenzio | Integrazione API |
| AC-42 | quoteId di altro candidato/contesto non può essere usato per scegliere | Test di contratto |
| AC-43 | Ricetta privata condivisa è leggibile solo attraverso membership e candidato; rimozione revoca accesso | Integrazione |
| AC-44 | Scadenza stanza blocca mutazioni; invito revocato non consente nuovi ingressi; polling si sospende quando nascosto | Browser e orologio controllato |
| AC-45 | Timer basato su istante riprende correttamente dopo cambio scheda; nessuna promessa di allarme a browser chiuso | Browser |
| AC-46 | Passaggi completati non scalano scorte; conferma “Ho cucinato” sì, una sola volta | E2E |
| AC-47 | Preferiti/storico persistono per sessione; export e cancellazione rispettano proprietà e diritti dei contenuti | Integrazione |
| AC-48 | URL remoto che reindirizza a rete privata, DNS non ammesso, payload troppo grande o schema non HTTPS vengono bloccati | Test del client HTTP sicuro |
| AC-49 | Principal A non legge/modifica risorse di B conoscendone UUID; CSRF e input non validi sono rifiutati | Test sicurezza API |
| AC-50 | Crash del worker e lease scaduta permettono recupero senza duplicare contenuti o osservazioni | Integrazione job |
| AC-51 | Primo provider reale supera campione, contesto, confezioni, freschezza e guasti del gate; evidenza documentata | Test contrattuale + verifica manuale |
| AC-52 | Provider disabilitato lascia utilizzabili catalogo/dispensa e mostra lo stato incompleto dei prezzi | E2E |
| AC-53 | Dati demo restano etichettati e non entrano in risultati reali o fallback di produzione | Integrazione e E2E |
| AC-54 | Percorsi fondamentali funzionano con tastiera, focus, zoom e screen reader; nessuno stato dipende solo dal colore | Automatico + manuale |
| AC-55 | Target prestazionali misurati sul dataset e ambiente dichiarati; nessuna ricerca budget limitata alla sola prima pagina | Profilazione e integrazione |
| AC-56 | Backup ripristinato in ambiente separato; migrazione compatibile e cancellazioni riapplicate | Prova operativa |
| AC-57 | README include avvio, configurazione, seed, test, deploy, limiti provider e feature completate | Revisione documentale |
| AC-58 | Nessun segreto client/log; token e URL sensibili redatti; payload privati non in cache condivisa | Ispezione build e test mirati |

### 26.3 Proprietà matematiche da verificare

Oltre agli esempi, verificare proprietà generali del motore:

- Nessun fabbisogno residuo negativo.
- Quantità acquistata sufficiente per i requisiti dichiarati determinati.
- Nessuna allocazione oltre la capacità di un lotto.
- Per un singolo gruppo autonomo, senza SKU condivisi con altri gruppi e a parità di candidati/prezzi, più scorte compatibili non aumentano la spesa mancante.
- Per un singolo gruppo autonomo, una maggiore quantità richiesta non riduce l'esborso minimo confrontato, in assenza di promozioni non lineari.
- L'ordine delle righe equivalenti non cambia il totale.
- Snapshot uguali e stessa engineVersion producono risultati identici.
- Somma delle quote di costo allocate ai requisiti uguale al costo del prodotto acquistato.
- Un prezzo mancante non viene trasformato in zero.
- Nessuna variante viola un vincolo rigido per migliorare il ranking.

Le proprietà devono specificare i propri presupposti. Le promozioni a soglia, per esempio, possono invalidare una monotonia economica ingenua.

### 26.4 Criteri R2

| ID | Feature | Dimostrazione richiesta |
|---|---|---|
| AC-R2-01 | Account | Migrazione guest e accesso su due dispositivi senza duplicare scorte |
| AC-R2-02 | Confronto negozi | Stesso fabbisogno e vincoli; incompleti non classificati come vincitori |
| AC-R2-03 | Menu | Quantità aggregate e limiti del tempo totale espliciti |
| AC-R2-04 | Avanzi | Previsioni distinte da disponibilità confermate |
| AC-R2-05 | Offerte | Condizioni applicate e scadenza verificata |
| AC-R2-06 | Foto/barcode | Bozza confermata prima di modificare dati autorevoli |
| AC-R2-07 | AI naturale | Stessi filtri e motore; nessun prezzo inventato; fonte non consentita non inviata |
| AC-R2-08 | Admin web | Ruoli e audit; disabilitazione provider senza corrompere storico |

### 26.5 Strategia dei test

Unit test per aritmetica, unità, parser e risultati dei voti. Test di integrazione con PostgreSQL per autorizzazioni, transazioni, deduplica e versioni. Test di contratto per adapter con payload utilizzabili e anonimizzati. E2E per i percorsi interi e gruppi con contesti browser indipendenti.

Non dipendere da siti live in ogni run della suite: usare fixture, più smoke test separati e limitati per gli adapter qualificati. Documentare la data dell'ultima verifica live.

Non creare test che controllano solo che una funzione restituisca il proprio mock. Ogni test deve provare una regola, un confine o un comportamento osservabile.


## 27. Roadmap di implementazione

### 27.1 Dipendenze e criterio generale

Ordine principale: **M0 → M1 → M2/M3 → M4 → M5 → M6**. M2 e M3 possono procedere in parallelo dopo che catalogo, contratti e modello ingredienti sono stabiliti. La verifica documentale di un provider reale può iniziare già in M0 e proseguire senza bloccare il resto.

Ogni milestone produce un risultato utilizzabile e verificabile. Nessuna milestone richiede di sviluppare tutte le feature R2. Non sono incluse stime di durata.

### M0 — Fondamenta eseguibili e contratti

**Obiettivo:** repository avviabile con React, API, database e separazione esplicita demo/produzione.

**Aree proposte:** app web/API, packages/contracts, packages/domain, packages/db, README, configurazione ambienti.

**Decisioni fissate:** stack della sezione 18; backend autorevole; sito senza installazione; dati demo isolati.

**Attività in ordine:**

1. Ispezionare l'eventuale repository e annotare adattamenti necessari.
2. Scegliere versioni stabili compatibili, bloccarle e registrare runtime.
3. Preparare schema minimo, migrazioni e comandi di avvio.
4. Definire Money, Quantity, RecipeVersion, SalesContext, PriceObservation, Quote e gli enum condivisi.
5. Implementare shell, temi, route e componenti accessibili essenziali.
6. Predisporre sessioni guest, controllo accessi e dati sintetici con due principal.
7. Predisporre provider demo e interfacce degli adapter.
8. Creare un registro delle fonti con stato iniziale verificabile, senza abilitazioni presunte.

**Verifica:** avvio pulito, migrazioni, build, controllo di tipi, deep link e isolamento guest. AC-01, AC-02, AC-49, AC-53, prima parte di AC-57/58.

**Completata quando:** un nuovo sviluppatore avvia frontend/API/database con le istruzioni e vede dati demo chiaramente riconoscibili; nessun segreto è nel bundle.

**Dipendenze:** nessuna.  
**Blocchi esterni:** nessuno per lo scheletro.

### M1 — Catalogo reale, ricette proprie e ingredienti

**Obiettivo:** salvare, consultare, filtrare e ridimensionare ricette senza dipendere da siti esterni.

**Aree:** catalogo UI/API, schema ricette/revisioni/ingredienti, parser quantitativo, seed.

**Decisioni fissate:** visibilità privata per import utente; revisioni immutabili; unità e resa distinte.

**Attività in ordine:**

1. Inserimento manuale e import JSON interno con validazione.
2. Canonici, sinonimi revisionati, unità e quantità originali.
3. Gestione delle rese in persone/pezzi e dei campi sconosciuti.
4. Catalogo, dettaglio, tassonomia e filtri non economici.
5. Ridimensionamento visibile con alternative, opzionali e conferme.
6. Preferiti minimi e attribuzione delle fonti.
7. Popolare il catalogo con contenuti utilizzabili e registrare la provenienza.

**Verifica:** AC-03/04/06, AC-11–AC-15, AC-30; controlli delle differenze tra versioni.

**Completata quando:** una ricetta propria è creata, trovata, aperta e adattata correttamente senza trasformare dati ignoti in valori inventati.

**Dipendenze:** M0.  
**Blocchi esterni:** disponibilità di contenuti utilizzabili per il catalogo pubblico, sostituibili da ricette originali.

### M2 — Importazione URL qualificata e revisione

**Obiettivo:** un flusso di import asincrono robusto, con risultati parziali e revisione.

**Aree:** providers, client HTTP sicuro, worker/jobs, import UI, bozze, registro fonti.

**Decisioni fissate:** allowlist, policy per capacità, JSON-LD come prima strategia, nessuna pubblicazione automatica.

**Attività in ordine:**

1. Implementare fetch protetto e controlli URL/redirect/DNS.
2. Implementare un adapter per una fonte effettivamente utilizzabile, oppure una pagina fixture servita in un ambiente test isolato.
3. Estrarre JSON-LD e strutture supportate con provenienza.
4. Eseguire batch, deduplica, annullamento e retry selettivo.
5. Mostrare ambiguità e completare la revisione.
6. Creare nuove revisioni senza corrompere ricette già usate.
7. Documentare la differenza tra adapter dimostrato in test e adapter abilitato in produzione.

**Verifica:** AC-05, AC-07–AC-10, AC-48 e AC-50.

**Completata quando:** un batch autorizzato può essere importato e corretto, gli errori non perdono i successi e URL pericolosi non provocano fetch.

**Dipendenze:** M1.  
**Blocchi esterni:** fonte concreta con accesso/riutilizzo adeguati per la prova live. GialloZafferano non viene attivato automaticamente per completare la milestone.

### M3 — Dispense, prezzi manuali e motore economico

**Obiettivo:** un preventivo verificabile che rispetti quantità, confezioni e dati mancanti.

**Aree:** pantry, pricing domain/API/UI, prodotti e osservazioni, quote immutabili.

**Decisioni fissate:** tre metriche; budget predefinito acquisti mancanti; solver R1 a formato singolo; nessuna stima implicita.

**Attività in ordine:**

1. Implementare dispense multiple e lotti noti/ignoti.
2. Implementare allocazione restrittiva, conferme di sufficienza e residui.
3. Implementare creazione transazionale di contesto/prodotto/prezzo manuali privati.
4. Implementare matching verificato e quantità utilizzabile delle confezioni.
5. Calcolare spesa completa/mancante e valore consumato.
6. Applicare freschezza, condizioni commerciali e stato del budget.
7. Produrre quote immutabili e riepiloghi di provenienza.
8. Esporre correzioni di quantità e selezione di prodotti compatibili.

**Verifica:** tutte le fixture A–E; AC-11–AC-29; proprietà numeriche con i presupposti indicati.

**Completata quando:** la fixture A produce gli importi previsti, i prezzi ignoti non fanno rientrare nel budget e un prezzo manuale è utilizzabile senza catalogo esterno.

**Dipendenze:** M1.  
**Blocchi esterni:** nessuno per il funzionamento con dati manuali/demo.

### M4 — Decisione individuale, lista e cucina

**Obiettivo:** flusso completo dal desiderio di mangiare alla preparazione.

**Aree:** ricerca/suggerimenti, liste, cucina, salvataggi, gestione del contesto.

**Decisioni fissate:** filtri unificati; extra come intervallo quando incerti; aggregazione prima delle confezioni; consumo esplicito.

**Attività in ordine:**

1. Collegare ricerca, dispense e preventivi senza fetch live per singola ricetta.
2. Implementare tre proposte e preset combinabili.
3. Separare risultati rigorosi e indicativi.
4. Generare liste da una o più ricette, con righe manuali.
5. Implementare preview server e applicazione idempotente del ricalcolo.
6. Implementare modalità cucina, timer e “Ho cucinato”.
7. Completare preferiti, storico, export e cancellazione.
8. Verificare assenza di risultati, perdita di connessione e ritorno al contesto.

**Verifica:** AC-03, AC-17, AC-28–AC-35, AC-45–AC-47 e percorsi mobile.

**Completata quando:** un ospite può inserire una dispensa, trovare una ricetta entro il budget verificabile, ottenere la lista e registrare il consumo senza duplicazioni.

**Dipendenze:** M3; M2 solo per la disponibilità dell'import URL.  
**Blocchi esterni:** nessuno per dati manuali.

### M5 — Scelta in gruppo e collaborazione

**Obiettivo:** scelta da più browser senza account obbligatori, con regole di consenso coerenti.

**Aree:** rooms, membership, inviti, round, voti, autorizzazioni contestuali e liste condivise.

**Decisioni fissate:** host distinto da invito; quorum congelato; voti indipendenti; risultati derivati; polling; nessun recupero host insicuro.

**Attività in ordine:**

1. Creazione stanza, ingresso e gestione dei ruoli.
2. Copia esplicita di vincoli e disponibilità condivise.
3. Gestione commensali rappresentati e ricette private condivise.
4. Avvio dei round e votazioni con versioni per voto.
5. Risultati/compromessi e conferma con ricontrollo del preventivo.
6. Lista condivisa con aggiornamenti concorrenti.
7. Gestione abbandoni, scadenze, revoche e perdita di connessione.

**Verifica:** fixture F e AC-36–AC-44; due o tre contesti browser separati; AC-32/35/49.

**Completata quando:** almeno tre browser possono raggiungere un accordo o compromesso senza conteggiare voti assenti, senza promuovere invitati a host e senza divulgare dispense private.

**Dipendenze:** M4.  
**Blocchi esterni:** nessuno.

### M6 — Provider reale, qualità e rilascio del nucleo

**Obiettivo:** completare il requisito dei prezzi osservati e rendere il sistema gestibile.

**Aree:** adapter prezzi, registro fonti, worker, deployment, backup, accessibilità, documentazione.

**Decisioni fissate:** almeno un contesto qualificato, nessuna promessa nazionale, disabilitazione per provider, demo fuori dai dati reali.

**Attività in ordine:**

1. Selezionare un provider concreto sulla base di accesso, condizioni, contesto e copertura.
2. Documentare mappatura dei dati e limiti commerciali.
3. Eseguire il campione operativo della sezione 11.8 e correggere incongruenze.
4. Abilitare aggiornamenti con rate limit, monitoraggio e fallback dichiarato.
5. Misurare prestazioni sui dati reali disponibili e sul carico dichiarato.
6. Completare audit di autorizzazioni, URL, cache e bundle client.
7. Verificare accessibilità manuale dei flussi.
8. Provare backup/ripristino e migrazioni.
9. Completare fonti, informazioni agli utenti e README di rilascio.
10. Consegnare un riepilogo delle feature complete, parziali e disattivate con motivazione.

**Verifica:** AC-24–AC-27, AC-48–AC-58 e regressione completa del flusso principale.

**Completata quando:** una fonte reale è usata con contesto e provenienza dimostrabili, le incertezze sono visibili e il rilascio può essere recuperato dopo guasto. Se manca la fonte, consegnare esplicitamente la variante “prezzi manuali”: il gate del recupero automatico resta aperto.

**Dipendenze:** M2–M5 e qualifica del provider.  
**Blocchi esterni:** accesso consentito, copertura e condizioni del primo provider reale; deploy pubblico se desiderato.

### M7 — Incrementi R2 indipendenti

Ordine consigliato: account → confronto negozi → avanzi/offerte → menu → input fotografico/naturale → pannello operatore. Il pannello può essere anticipato quando la gestione manuale del catalogo lo giustifica.

Ogni incremento riprende la relativa sezione 17, aggiunge migrazioni/API necessarie, mantiene invarianti di costi e privacy e dimostra il suo criterio AC-R2. Non avviare tutti gli incrementi insieme senza una priorità di prodotto esplicita.

### 27.2 Verifica finale del sistema

La dimostrazione finale deve contenere almeno tre percorsi:

**Percorso A:** due persone, dispensa con quantità parziali, budget totale, ricetta compatibile, costo per confezioni e lista.

**Percorso B:** tre votanti, vincoli differenti, ricetta privata condivisa, voto assente, compromesso, prezzo aggiornato prima della scelta e lista condivisa.

**Percorso C:** import parziale, provider prezzi indisponibile, prezzo manuale di prodotto nuovo e continuazione del percorso senza numeri inventati.

Mostrare fonte e stato dei dati in tutti i percorsi. Nessuna funzionalità può essere considerata completa solo perché il suo pulsante esiste.

## 28. Decisioni aperte e consegna finale

### 28.1 Cosa è pronto

Il nucleo può essere implementato senza chiedere alla proprietaria quale ORM, sistema di cache o algoritmo di arrotondamento preferisce: le decisioni proposte sono definite e verificabili.

La prima milestone da eseguire è M0, seguita da M1. L'implementazione non è stata iniziata per produrre questo documento.

### 28.2 Questioni esterne ancora da risolvere

| Questione | Stato | Conseguenza |
|---|---|---|
| Primo negozio/area pilota | Non scelto | Si sviluppa con contesti manuali; la copertura live va provata lì |
| Accesso e riutilizzo GialloZafferano | Condizioni consultate, integrazione non provata | Adapter predisposto ma non presunto abilitabile |
| Primo provider prezzi | Candidati documentati, integrazione non provata | Gate M6; manuale/demo disponibili prima |
| Contenuti pubblici iniziali | Da reperire/produrre e revisionare | Registrare origine e capacità per ciascuna fonte |
| Uso privato o lancio pubblico | Non specificato | R1 ha privacy e permessi coerenti in entrambi i casi; pubblicazione richiede configurazione reale |
| Dominio e hosting | Non scelti | Nessun nome di dominio è dichiarato libero o acquistato |
| Account, email e AI | R2, provider non scelti | Non bloccano R1 |

Il documento non promette accesso a servizi, dati o licenze non disponibili. La scelta del primo negozio e del deploy può essere discussa mentre il nucleo viene implementato, senza riprogettare il dominio.

### 28.3 Consegna attesa dall'AI implementatrice

Al termine del lavoro deve essere disponibile il codice, non solo una descrizione o uno screenshot. Il repository deve includere configurazione esempio senza segreti, migrazioni, seed, test significativi, istruzioni di avvio e informazioni sui provider.

La relazione finale deve distinguere chiaramente:

- Funzioni funzionanti e verificate.
- Funzioni di R1 ancora parziali.
- Provider attivi, disabilitati e dimostrativi.
- Limiti noti del solver e della copertura.
- Prove effettuate e prove non eseguite.
- Incrementi R2 deliberatamente non ancora implementati.

Non segnare come completato il recupero dei prezzi reali se si dispone soltanto di un array di esempio. Non aggiungere acquisti, installazioni obbligatorie o un modello AI necessario a ogni ricerca.

### 28.4 Brief breve da incollare all'altra AI

> Realizza **Boh, fame.**, un sito responsive in React e TypeScript utilizzabile senza installazione, seguendo questa specifica come riferimento. Il sito aiuta a scegliere cosa cucinare da soli, in coppia o in gruppo in base a ingredienti, tempo, difficoltà, categoria, occasione e budget. Parti da M0 e sviluppa incrementi completi e verificabili. Mantieni separati ingredienti, prodotti, contesti di vendita e osservazioni di prezzo; calcola le confezioni intere e non trasformare dati mancanti in zero. I contenuti e i connettori esterni richiedono provenienza e capacità verificate. Implementa il nucleo anche con fonti manuali/originali e demo dichiarate, ma non presentare una demo come integrazione reale. Segnala con precisione eventuali gate esterni ancora aperti.

## 29. Fonti consultate

Verifica documentale effettuata per questa specifica il **15 dicembre 2026**. Sono state consultate pagine ufficiali; non è stato eseguito un collaudo operativo completo dei siti di ricette o supermercati.

Le fonti sostengono i fatti tecnici e commerciali indicati. Scelte di prodotto, soglie, algoritmi, architettura, retention e numeri delle fixture sono proposte originali di questa specifica.

| Rif. | Fonte primaria | Utilità e limite |
|---|---|---|
| [S01] | Schema.org — Recipe | Campi e forme dei dati delle ricette; non prova completezza o diritti di un sito |
| [S02] | Google Search Central — Recipe structured data | Esempi JSON-LD, passi/sezioni, resa e durate |
| [S03] | Mondadori — Condizioni generali GialloZafferano | Limiti di utilizzo dei contenuti e clausola sui sistemi AI; non un'autorizzazione per Boh, fame. |
| [S04] | Open Prices — API | Documentazione degli ambienti e dell'accesso |
| [S05] | Open Prices — Data | Modalità di disponibilità e condizioni dei dati; copertura locale non verificata |
| [S06] | Conad — Prodotti e promozioni | Variabilità per negozio e condizioni fedeltà |
| [S07] | Carrefour — Condizioni generali di vendita | Differenze di canale, peso variabile, condizioni e costi di acquisto |
| [S08] | React — Build a React app from scratch; Vite — Guide | Impostazione React con build tool; dipendenze/compatibilità da fissare nello sviluppo |
| [S09] | Hono — Node.js | Adapter e utilizzo del backend su Node |
| [S10] | Drizzle ORM — Overview | Modello di accesso ai dati TypeScript e gestione schema |
| [S11] | TanStack Query — React overview | Gestione dello stato remoto nel frontend |
| [S12] | W3C — WCAG 2.2 | Obiettivo di accessibilità verificabile |
| [S13] | OWASP — SSRF Prevention Cheat Sheet | Principi di protezione delle richieste server verso URL esterni |

[S01]: https://schema.org/Recipe
[S02]: https://developers.google.com/search/docs/appearance/structured-data/recipe
[S03]: https://digital.mondadori.it/docs/giallozafferano/condizioni_di_partecipazione.html
[S04]: https://openfoodfacts.github.io/open-prices/guides/API/
[S05]: https://openfoodfacts.github.io/open-prices/guides/data/
[S06]: https://spesaonline.conad.it/faq-e-supporto/prodotti-e-promozioni
[S07]: https://www.carrefour.it/condizioni-generali-di-vendita.html
[S08]: https://react.dev/learn/build-a-react-app-from-scratch
[S09]: https://hono.dev/docs/getting-started/nodejs
[S10]: https://orm.drizzle.team/docs/overview
[S11]: https://tanstack.com/query/latest/docs/framework/react/overview
[S12]: https://www.w3.org/TR/WCAG22/
[S13]: https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html

Guida Vite consultata separatamente: https://vite.dev/guide/

Prima di attivare un provider, riaprire documentazione e condizioni effettive alla data dell'implementazione. Le verifiche di questa specifica non sostituiscono il test del connettore né garantiscono che l'accesso rimanga invariato.

## 30. Glossario

| Termine | Significato in Boh, fame. |
|---|---|
| Ricetta | Identità di un piatto con revisioni, ingredienti e contenuti visualizzabili |
| Revisione | Versione immutabile della ricetta usata per riprodurre una scelta o un calcolo |
| Preparazione | Ricetta/revisione, porzioni e varianti selezionate per una specifica occasione |
| Ingrediente canonico | Identità normalizzata con attributi rilevanti |
| Requisito/fabbisogno | Quantità di ingrediente necessaria alla preparazione o lista |
| Prodotto/SKU | Articolo commerciale con formato e identità nel provider |
| Contesto di vendita | Negozio o area, canale e servizio a cui appartiene il prezzo |
| Osservazione | Prezzo rilevato con fonte, data e condizioni |
| Dispensa | Disponibilità dichiarate dall'utente, con quantità note o da confermare |
| Lotto | Singola disponibilità con quantità, attributi e scadenza facoltativa |
| Extra | Gruppo di ingrediente ancora da integrare; non numero di confezioni |
| Preventivo/quote | Snapshot del calcolo economico, delle fonti e delle assunzioni |
| Copertura | Quanti fabbisogni della metrica risultano valutabili |
| Freschezza | Età e validità dell'osservazione rispetto alla policy |
| Stima indicativa | Importo con assunzioni/variabilità che non prova un budget rigoroso |
| Principal | Identità tecnica proprietaria dei dati, anche senza account |
| Membership | Diritto di partecipare a una specifica stanza |
| Round | Insieme congelato di partecipanti, vincoli e candidati sottoposti a voto |
| Accordo | Tutti i votanti inclusi hanno espresso sì |
| Compromesso | Tutti hanno votato, nessun no, almeno un sì e almeno un forse |
| Provider/adapter | Modulo che recupera e traduce una fonte autorizzata nel modello interno |
| Gate | Condizione esterna verificabile richiesta prima di dichiarare completa una capacità |

---

**Fine della specifica.** I requisiti del nucleo sono descritti in modo da poter avviare l'implementazione; le dipendenze esterne e le estensioni rimangono esplicite.
