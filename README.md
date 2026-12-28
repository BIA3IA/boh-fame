# Boh, fame.

Sono le otto. Apri il frigo, lo richiudi, lo riapri come se nel frattempo potesse essere comparsa
una lasagna. «Cosa mangiamo?» «Boh.» «Ma hai fame?» «Sì.»

Ho fatto questo sito per quel momento lì. Gli dici in quanti siete, quanto tempo c'è, cosa hai in
casa e dove fai la spesa, e ti mette davanti tre ricette, ognuna con il suo perché e con quanto ti
tocca spendere. Il difficile non è cucinare. È decidere cosa.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/scegli-dark.webp">
  <img src="docs/images/scegli-light.webp" alt="La pagina «Boh, scegli tu» su computer: i filtri in alto e tre proposte con gli ingredienti che hai già, quelli da comprare e la spesa stimata" width="100%">
</picture>

<sub>Negozi e prezzi qui sono inventati (modalità demo), le ricette sono quelle di prova. Un prezzo che non
sappiamo resta ignoto, e il totale dice quanti ne mancano: non diventa zero.</sub>

Se anche tre proposte sono troppe, c'è la ruota. Ci scrivi quello che vuoi, dalla carbonara al
sushi sotto casa, e poi non si discute.

<p>
<img src="docs/images/ruota.webp" alt="Animazione su telefono: la ruota con quattro idee per cena gira, si ferma e dice chi ha vinto" width="32%">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/lista-dark.webp">
  <img src="docs/images/lista-light.webp" alt="La lista della spesa su telefono, con il totale da spendere e le righe divise per reparto" width="32%">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/cucina-dark.webp">
  <img src="docs/images/cucina-light.webp" alt="La modalità cucina su telefono, con un passaggio alla volta della carbonara e il pulsante per il timer" width="32%">
</picture>
</p>

## Cosa ci fai

- **Scegliere.** Tre proposte da persone, tempo, budget, dispensa e negozio. «Altre idee» ne pesca
  tre nuove, «Non lo so, sorprendimi» sceglie per il prossimo pasto.
- **Decidere in tanti.** Mandi un link, gli amici entrano con un nome e votano Sì, Forse o No.
  Oppure ognuno mette un piatto sulla ruota e il server estrae una volta sola, uguale per tutti.
- **Fare il resto.** Ricette tue o importate da un link, dispensa, lista della spesa, calendario
  dei pasti e la modalità cucina per seguire i passaggi con le mani infarinate.

Home, catalogo, proposte, ruota, gruppi e modalità cucina funzionano senza account. Dispensa,
liste personali, calendario e ricette tue chiedono l'accesso con [PocketID](#accesso-con-pocketid).
Sotto ci sono React e TypeScript, un'API Hono e PostgreSQL. La specifica completa è in
[`docs/spec.md`](docs/spec.md), decisioni e scostamenti in [`docs/decisions.md`](docs/decisions.md),
fonti di ricette e prezzi in [`docs/sources.md`](docs/sources.md).

## Avvio in locale

Servono [mise](https://mise.jdx.dev) e Docker.

```sh
mise install                                   # Node 26.13.1 e pnpm 12.29.0
pnpm install
docker compose -f compose.dev.yml up -d --wait # PostgreSQL su una porta casuale
eval "$(scripts/dev-env.sh)"                   # DATABASE_URL, TEST_DATABASE_URL, DEMO_MODE=true
pnpm db:migrate
pnpm db:seed                                   # registro fonti, 18 ricette di prova, dati demo (sintetici)
pnpm dev                                       # API su :3000, sito su http://localhost:5173
```

Vite inoltra `/api` all'API, quindi il browser vede un'unica origine come in produzione.
Per usare altre porte: `PORT=3100 APP_ORIGIN=http://localhost:5200` per l'API,
`WEB_PORT=5200 API_PROXY_TARGET=http://127.0.0.1:3100` per il sito.

Spegnere tutto: `docker compose -f compose.dev.yml down -v`.

<details>
<summary>Provare anche dispensa e liste senza un PocketID vero</summary>

I test del browser usano un finto provider di accesso, che va bene anche a mano (solo in locale).
In un terminale:

```sh
node tests/e2e/fake-oidc.mjs   # in ascolto su 127.0.0.1:4175
```

In un altro, dopo `eval "$(scripts/dev-env.sh)"`:

```sh
OIDC_ISSUER=http://127.0.0.1:4175 OIDC_CLIENT_ID=e2e-client OIDC_CLIENT_SECRET=e2e-secret pnpm dev
```

«Accedi con PocketID» ti fa entrare subito, con un'identità inventata.

</details>

## Stato

<details>
<summary>La tabella delle milestone</summary>

| Milestone | Contenuto | Stato |
| --- | --- | --- |
| M0 | Fondamenta: monorepo, API, database, sessioni ospite, shell, temi, dati demo | **Fatto** |
| M1 | Catalogo, ricette proprie, ingredienti, ridimensionamento | **Fatto** |
| M2 | Importazione da URL (JSON-LD) e revisione | **Fatto** |
| M3 | Dispense, prezzi manuali, motore dei costi | **Fatto** |
| M4 | Tre proposte, lista della spesa, modalità cucina | **Fatto** |
| M5 | Stanze di gruppo, voti e ruota della fortuna | **Fatto** |
| M6 | Prima fonte prezzi reale, deploy su VPS, backup | **Fatto, variante «prezzi manuali»**: deploy, backup, limiti, pulizia e comandi operatore pronti; Open Prices collegata ma non attiva (dati insufficienti nelle zone pilota). Dal 22/12/2026 si vedono i negozi e i prezzi caricati in blocco (`docs/ingest.md`), con «da verificare» accanto: mancano la provenienza e il confronto di una ventina di prezzi con lo scaffale |
| R2 · Case | Case condivise (#43, `docs/algoritmi/condivisione.md`): membri, inviti, dispense e liste di casa | **Fatto**: modello, API e interfaccia (pagina Casa, inviti, selettore «La mia · Casa …», lista di casa con spunte e coda senza rete); il calendario di casa e le ricette condivise con la casa sono arrivati con #29 |
| R2 · Alimenti | Il catalogo degli alimenti (#38, `docs/algoritmi/alimenti.md`) | **Passi 1–9 fatti**: colonne, letture, reparti, unità, corpus, abbinatore, catalogo di 515 alimenti con famiglie, plurali e conversioni; il job che rilegge le righe salvate e abbina i prodotti caricati (`CATALOG_RELINK`: di default conta soltanto); la coda dell'operatrice in `/operatore/catalogo` (9a: nomi non riconosciuti, sinonimi e alimenti proposti, correzioni, righe da rivedere) e i doppioni, con unione e «Annulla unione» (9b); in `/alimenti` ognuno unisce i propri alimenti privati doppi, con «Annulla», e ne aggiunge di nuovi (anche dalla dispensa e da una ricetta privata) |
| R2 · Codice a barre | Leggere i codici a barre (#42, `docs/algoritmi/codice-a-barre.md`) | **Fatto, ma nessuno l'ha provato su prodotti veri**; Open Food Facts risponde solo con `OFF_LOOKUP_ENABLED=true` sul server: `parseBarcode`; in dispensa «Aggiungi con il codice» legge il codice dalla fotocamera (lettore del browser o libreria WebAssembly dal nostro sito) o scritto a mano, e lo controlla. L'API dice che prodotto è (codici tuoi, poi i nostri prodotti e quelli delle catene, poi Open Food Facts), propone l'alimento, mostra i prezzi del negozio scelto e ricorda la tua scelta. La dispensa mostra la scheda del prodotto, fa confermare l'alimento e salva il lotto con codice e allergeni dell'etichetta. Nelle liste, personali, di casa e di gruppo, «Spunta con il codice» trova la riga e la spunta. Una tabella rivista porta da 237 categorie di Open Food Facts a 202 alimenti. La proprietaria ha rinunciato alla prova a mano su 20 codici |
| R2 · Frigo | Il frigo che si svuota (#41, `docs/algoritmi/frigo.md`) | **Passi 1–5 e 7 di 7, stime spente**: «Finito», «Buttato» e la correzione come fatti registrati (#33); «Aggiungi gli acquisti alla dispensa» dalla lista, con le confezioni vere (#30, #4); «Da tenere sempre» e «Da ricomprare» dai fatti, che la lista nuova propone (#30); luogo, «aperto il» e date di scadenza proposte; «da usare presto» nei consigli e la riga «da controllare» nella lista. Il ritmo imparato e la sua simulazione ci sono nel codice (`pnpm --filter @boh/domain sim:frigo`), ma non raggiungono gli obiettivi: «Sta finendo» per stima resta spento, e al suo posto la lista ha «Dai un'occhiata prima di uscire», solo con i fatti. Le domande del giorno (6) per ora non si fanno: `docs/decisions.md`, «Frigo, passo 7» |
| R2 · Calendario | Calendario personale e di casa, «Riempi i giorni vuoti», commenti, spesa della settimana (#29, `docs/algoritmi/calendario.md`) | **Passi 1–10 fatti** (elenco e stato di ogni passo in `calendario.md` §14): calendario personale, di casa, «A tavola» con presenze e ospiti, commenti, «Metti in calendario» e «Proposte per questo posto», la spesa della settimana (#40), «Ho cucinato» con la dispensa del calendario, «Riempi i giorni vuoti» con anteprima, avanzi, regole dei pasti.<br>**Pasto da decidere** ([`calendario-proposte.md`](docs/algoritmi/calendario-proposte.md)): passi 4a0–4c fatti, con opzioni, voti «Mi va», scadenza e ruota.<br>**Vista Giorno e commenti personali** ([`calendario-giornaliero.md`](docs/algoritmi/calendario-giornaliero.md)): passi A–D fatti |

</details>

<details>
<summary>Cosa funziona oggi, nel dettaglio</summary>

Cosa funziona oggi (M0–M6):

- Home con le scorciatoie, navigazione dalla barra in alto (sul telefono un unico «Menu»), tema scuro/chiaro.
  La ricetta di oggi e le altre idee seguono feste e stagione (e i tuoi gusti, con un account),
  sono pensate per un pasto principale tutto il giorno, ognuna con il suo perché; con un account
  almeno tre delle nove sono ricette che non hai mai cucinato, finché ce ne sono. Le liste della
  spesa lasciate a metà mostrano le loro ricette.
- **Cosa serve l'account** (dettagli in `docs/decisions.md`): senza account si usano home,
  catalogo e ricette pubbliche, Privacy, `/scegli` (persone, tempo, budget, negozi
  pubblici, senza dispensa), il costo con i negozi pubblici, la modalità cucina (si finisce senza
  salvare) e tutti i gruppi. Dispense, liste della spesa personali, negozi e prezzi propri,
  ricette proprie e importazioni, preferiti e storico servono un account: al loro posto c'è un
  pannello «Accedi con PocketID». L'API risponde `403 ACCOUNT_REQUIRED` agli ospiti e `401` senza
  sessione.
- Sessione ospite creata quando serve (gruppi, costo, avanzamento in cucina), cookie `HttpOnly`,
  scadenza dopo 90 giorni di inattività; esportazione e cancellazione dei dati personali per
  ospiti e account.
- **Dispense**: crea, rinomina, elimina; ingredienti con quantità oppure «ce l'ho ma non so
  quanto», posto, scadenza (con una data proposta), «L'ho aperto», modifica e rimozione con controllo
  di versione, le basi in un tocco; la prima dispensa è già quella della spesa.
  «Boh, dispensa» apre subito l'ultima guardata e il selettore dice di chi è («La mia», «Casa …»).
  In testa «Da usare presto» (scaduto o entro tre giorni), poi una scheda per posto («Frigo», «Freezer»,
  «Dispensa», «Senza un posto»): una riga per cosa, con le modifiche chiuse dietro la matita. «Conta per la
  spesa» è un interruttore; nome, nuova dispensa, casa ed eliminazione stanno in un menu.
  Su ogni ingrediente «Finito» (un tocco, con «Annulla») e «Buttato» (tutto o una parte, con il motivo se vuoi);
  finiti e buttati restano tra i «Finiti» con quando e, in casa, chi. Ogni cambiamento è un evento
  che non si cancella e si applica una volta sola (`docs/algoritmi/frigo.md` §4).
  Eventi di inventario idempotenti (acquisto/consumo) via API; un acquisto senza quantità diventa
  «c'è», senza numero; con una data diventa una scorta a sé.
  «Da tenere sempre» (con una soglia facoltativa, anche per tutta la casa) e «Da ricomprare»
  dai fatti: finito, buttato, non c'è o sotto soglia, mai per stima; una cosa «non so quanto»
  non diventa da ricomprare (`docs/algoritmi/frigo.md` §5.5).
  «Aggiungi con il codice» legge un codice a barre con la fotocamera o scritto a mano e ne
  controlla l'ultima cifra, poi mostra il prodotto e propone alimento e quantità, da confermare (`docs/algoritmi/codice-a-barre.md`).
- **Negozi**: ricerca, negozio in uso ricordato nel browser, negozi tuoi privati, prezzi inseriti
  a mano (prodotto, confezione, prezzo, data, disponibilità) validi solo per quel negozio.
  **Negozi vicini** (con un account): supermercati e alimentari da OpenStreetMap intorno alla tua
  posizione o a un comune o CAP, entro 1, 2 o 5 km; quello scelto diventa un tuo negozio, con il
  listino della sua catena, se c'è, e i prezzi che inserisci tu. La posizione non si salva (`docs/decisions.md`, «Negozi vicini»).
- **Costo delle ricette** nel dettaglio: un numero solo («Circa 5,68 €», quello che resta da
  comprare) con la quota a persona e, a parole, cosa lascia fuori; le altre due metriche come frasi
  quando dicono qualcosa di diverso; le righe di quello che si compra sempre in vista (prodotto,
  confezione, prezzo e data), con «Ce l'ho» / «Lo compro» per q.b. e per gli ingredienti di
  quantità ignota; negozio, dispensa, carta fedeltà e budget dietro «Cambia». La stima si aggiorna
  da sola e segue dosi, alternative, facoltativi e arrotondamenti scelti (`docs/decisions.md`,
  «Il costo della ricetta, da capo»).
  Motore deterministico in `packages/domain` con le fixture A–E della spec.
- **Fonti**: stato e permessi di ognuna in `docs/sources.md`, senza una pagina sul sito. GialloZafferano, TikTok e «Altri siti» (qualsiasi
  sito con i dati della ricetta nella pagina, o senza se a leggerla è l'AI con la tua chiave) sono attive per l'importazione su richiesta, con le ricette salvate pubbliche e le foto solo linkate; Open Prices è "in verifica" e non viene usata (se un giorno lo sarà,
  ogni suo prezzo mostrerà fonte, data e licenza ODbL).
- **Ricette**: il catalogo sono le ricette importate (pubbliche, una per pagina d'origine) e le
  ricette proprie rese pubbliche; in sviluppo e nei test ci sono anche 18 ricette di prova scritte
  per il progetto, che in produzione non esistono (`docs/decisions.md`, «Ricette pubbliche»). Ricerca, filtri per
  categoria, difficoltà, occasione, tempo e caratteristiche, preset «Zero sbatti» e «Oggi facciamo
  gli chef», paginazione «Carica altre». I filtri stanno nell'URL.
- **Dettaglio**: tempi distinti, dosi ridimensionabili (persone, pezzi o peso; mai pezzi→persone),
  arrotondamenti espliciti per uova e simili, alternative e facoltativi, testo originale.
- **Ricette tue**: inserimento con ingredienti scritti a mano («200 g di farina», «sale q.b.»,
  «oppure …», sezioni), anteprima di come vengono letti, versioni immutabili, eliminazione.
  Nascono private; con l'interruttore «Privata» spento vanno nel catalogo per tutti (un titolo
  già pubblico risponde «C'è già: apri la ricetta»).
- **Preferiti** dell'account.
- **Importazione da link** (`/importa`): un campo solo per uno o più link, fino a 20, uno per riga;
  accanto, «Scrivila tu». (L'API accetta anche la selezione consigliata di 41 classici di
  GialloZafferano, che la pagina non offre più.) Le pagine si leggono in background (dati strutturati
  JSON-LD, poi microdata). Sotto il campo c'è quello che aspetta te, da ogni importazione, in tre
  gruppi: «Da controllare» (le bozze pronte), «In lettura» e «Non riuscite»; ogni riga ha i suoi
  pulsanti («Controlla», «Non la voglio», «Ferma», «Riprova», «Toglila»). Con tanti link un resoconto
  dice com'è finito ognuno, anche i ripetuti e quelli che non sono link. In fondo le ultime 4 ricette
  importate, con «Vedi tutte». Ogni ricetta arriva come bozza da controllare
  (`/importazioni/:id`), con note su cosa non è stato letto con certezza; si salva solo con una
  categoria (proposta quando si deduce, altrimenti la scegli con un tocco); salvata, va nel catalogo
  per tutti (anche senza account) e mostra sempre fonte, autore e link
  all'originale; solo chi l'ha importata la modifica o la elimina. Le foto restano sul sito
  d'origine, solo linkate. Una pagina già nel catalogo non si importa di nuovo: c'è «Apri la
  ricetta». Chi reimporta una propria ricetta la cui fonte è cambiata ne ottiene una nuova versione.
- **Segnalibri**: quando una pagina non ha una ricetta leggibile ma solo titolo e foto, o il sito
  non è tra quelli che leggiamo, la sua riga offre «Salva il link» (con il
  titolo trovato, o scritto da te; il sito che non leggiamo non si apre mai) e «Scrivila tu». I
  segnalibri sono privati, in «Da completare» tra le tue ricette (`/ricette?mie=1`), fuori da
  catalogo, consigli e ruota; «Scrivila tu» apre il modulo con titolo e link, e la ricetta salvata
  cita il link.
- **Accesso con PocketID** (facoltativo, vedi sotto): da Impostazioni, dal menu dell'omino in alto a destra o dal
  pannello delle parti riservate. Chi era ospite diventa un account e ritrova tutto, anche
  quello salvato prima che servisse l'account; se l'account esisteva già, i dati dell'ospite vi
  confluiscono. Senza configurazione il sito lo dice e le parti riservate restano chiuse.
- **Video TikTok**: in `/importa` si incolla il link di un video (anche quello corto di
  «Condividi»). Serve una **chiave AI propria**, salvata nelle Impostazioni: senza, i link TikTok non
  si importano (`docs/algoritmi/chiavi-ai.md`). Leggiamo solo la risposta pubblica oEmbed (didascalia e autore), mai il video,
  e ne facciamo una bozza dalla didascalia; la ricetta salvata è pubblica e mostra «Da TikTok ·
  @autore · video originale». Se la didascalia non ha gli ingredienti la bozza lo dice e tiene il link.
  La didascalia si legge anche su una riga sola e in inglese o rumeno; se le regole non bastano la legge
  l'AI, con la chiave di chi importa, e se l'AI non riesce resta la bozza delle regole, con il motivo;
  si vede sempre intera in revisione e si copia nel modulo con «Copia negli ingredienti» o «Copia
  nei passaggi».
  Se la ricetta è detta a voce, nella revisione si può aggiungere il video salvato dal telefono
  («La ricetta è detta nel video?»): lo ascolta whisper.cpp sulla macchina, e dopo «È questo
  video?» le parole riempiono i campi che la didascalia lascia vuoti. Spento per ora
  (`TRANSCRIBE_ENABLED`, `docs/deploy.md` «La voce dei video»).
- **Scopri** (home e `/scegli`): persone, tempo, dispensa, negozio, budget e ingredienti da
  comprare, nessuno obbligatorio e ricordati nel browser. Tre proposte con le ragioni prese dai
  dati («Hai già 4 ingredienti su 5», «25 minuti totali», «Rientra nel budget stimato») e la spesa
  mancante etichettata; preset combinabili «Svuota frigo», «Zero sbatti», «Ho un budget»,
  «Veloce»; «Altre idee» e «Non lo so, sorprendimi» che non finiscono mai (finito il giro ne comincia
  un altro); un «Sorprendimi» che propone per il prossimo pasto (pranzo fino alle 15, poi cena;
  a pranzo nei giorni feriali più spesso le ricette veloci) e, per chi ha un account, tiene conto
  di cosa ti è piaciuto, dei preferiti e di cosa hai mangiato negli ultimi giorni, con almeno una
  carta su tre che non hai mai cucinato finché il giro ne ha; risultati
  indicativi in un blocco separato con cosa non si può verificare; nessun allargamento automatico
  dei filtri, ma proposte esplicite per farlo. Tornando da una ricetta le proposte sono le stesse.
- **Costo sulle card del catalogo**: una richiesta per pagina (`/recipe-estimates`), mai una per
  card, solo dati già nel database.
- **Liste della spesa** (`/liste`): da una o più ricette con dosi indipendenti, righe aggregate
  per confezioni intere e per reparto, quantità richiesta e mancante, prezzo, motivo
  dell'incertezza, ricette che contribuiscono, vista per reparto o per ricetta; righe a mano, anche
  scelte tra i prodotti del negozio e assegnate a una ricetta; ogni riga si può togliere; spunte esplicite (anche offline:
  restano «non salvate» e partono al ritorno della connessione); note, reparto e prezzo pagato;
  copia testo e stampa; dopo la spesa, «Aggiungi gli acquisti alla dispensa» porta in una
  dispensa le confezioni intere prese (quantità correggibili, vuoto vuol dire «non so quanto»,
  scadenza facoltativa), una volta sola per riga anche in una lista di casa. Cambiare ricette,
  dosi, negozio o dispensa mostra prima un'anteprima del server, poi la applica una volta sola
  (le righe prese, quelle a mano e quelle da ricomprare restano, con «da integrare» e «già
  acquistato, non più necessario»). «Altri negozi» dice quanto costa altrove quello che resta da
  prendere, prima chi ha un prezzo per più righe. Una lista nuova propone anche quello che la dispensa dice da
  ricomprare, una volta sola, con il motivo e senza prezzo finché il motore non lo sa calcolare.
  Se di una cosa in dispensa non si sa la quantità, o è lì da più del solito, la lista lo chiede
  sulla riga: «C'è» o «Da comprare».
- **Modalità cucina** (`/cucina/:id`): un passaggio alla volta con indice e frecce della
  tastiera, timer per le durate scritte nei passaggi o inserite a mano (istante di fine, ripresi
  dopo cambio scheda o ricarica, segnale sonoro dopo un tocco e sempre visivo), schermo sempre
  acceso a richiesta, avanzamento salvato per revisione. «Leggi i passi» (spento all'inizio) legge ogni
  passo con la voce italiana del dispositivo e dice quale timer è finito; chi ha un account sente una
  voce personale, se è accesa e l'audio di quel passo c'è (`docs/algoritmi/voce-cucina.md`). «Hai cucinato?» registra nello storico e,
  solo se richiesto, toglie dalla dispensa le quantità indicate, una volta sola anche ripetendo.
- **Calendario** (`/calendario`): i pasti della settimana o di un giorno, per te («Il mio») o per una
  casa: ricette o voci libere, chi è a tavola, ospiti, commenti, «Proposte per questo posto». Un pasto
  può restare «Da decidere»: opzioni, «Mi va» con una scadenza, oppure «Gira la ruota». «Riempi i giorni
  vuoti» propone una ricetta per ogni posto vuoto e salva solo quando confermi. «Crea la lista della spesa»
  porta i pasti scelti in una lista e avvisa se poi il calendario cambia. Un pasto si sposta con «Sposta»
  o, su schermo largo, trascinandolo, e «Annulla» lo rimette dov'era. «Ho cucinato» segna il pasto
  e scala la dispensa del calendario una volta sola, anche se lo premete in due.
- **Storico** (`/storico`): piatti cucinati con «Rifarei / Così così / Non rifarei» e note
  private; incluso nell'esportazione e nella cancellazione dei dati.
- **Allergie e cibi che non mangi** (`/impostazioni#allergie`, con account): i 14 allergeni
  del regolamento UE e fino a 30 ingredienti. Le ricette che li contengono non vengono mai
  proposte in «Boh, scegli tu», nelle stanze e nella ruota; nel catalogo e nella ricetta hanno
  il badge «Contiene: …» o «Da controllare» quando i dati non bastano.
- **Boh, sceglie la ruota** (`/ruota`, anche da ospite): una ruota tutta tua, con idee scritte a
  mano (fino a 12, salvate nel browser) e «Non lo so, riempila tu», con lo
  stesso modo di consigliare di Sorprendimi: tipi di piatto diversi, adatti al prossimo pasto, e,
  con un account, più spesso
  quello che ti è piaciuto e i preferiti, almeno un'idea su tre mai cucinata, mai «Non rifarei» o
  allergie; i piatti appena cucinati
  solo se le altre idee non bastano. Con una dispensa, qui, nella home e in Sorprendimi escono più
  spesso le ricette che usano quello che sta per scadere, e lo dicono.
- **Decidiamo insieme** (`/gruppi`): stanza con un link d'invito da copiare o condividere,
  ingresso con un nome e senza account, vincoli scritti per quella stanza (dieta, ingredienti da
  evitare) visti dagli altri solo in forma aggregata, condivisione esplicita di ingredienti della
  propria dispensa e di ricette private. L'host sceglie da 3 a 12 ricette adatte a tutti (con
  prezzi del negozio della stanza e budget), proposte dallo stesso motore di Sorprendimi e della
  home: feste, stagione, varietà e, per chi accende «Usa i miei gusti per i suggerimenti» con un
  account, i gusti di tutti («non dispiace a nessuno», un «non rifarei» toglie la ricetta). Ognuno
  vota Sì/Forse/No, il server calcola accordo
  unanime, compromesso o indecisione, e l'host conferma la scelta con il prezzo ricontrollato.
  Lista della spesa condivisa: tutti spuntano, aggiungono righe e note; chiunque può copiarla tra
  le proprie liste. Aggiornamento automatico ogni pochi secondi, in pausa con la scheda nascosta.
- **Ruota della fortuna** (`/gruppi?modo=ruota`): ognuno mette un piatto (ricetta o testo),
  l'host gira, il server estrae una volta sola e tutti vedono la stessa ruota fermarsi sullo
  stesso piatto; «Rigira» e lo storico dei giri, «Aggiungi alla lista» per il vincitore.
- Stanze con scadenza (`ROOM_TTL_HOURS`, default 72 ore) e numero massimo di persone
  (`ROOM_MAX_MEMBERS`, default 12); scadute o chiuse restano leggibili.

Fonti prezzi: **una sola si legge da qui, Esselunga online**, e solo con `PROVIDER_REFRESH_ENABLED=true` sul server. I listini delle catene
(`docs/decisions.md`, «Un listino per catena») arrivano da un programma a parte e valgono in ogni negozio della catena, solo per chi ha un account. Ci sono poi i prezzi che inserisci tu
(privati), quelli caricati in blocco con l'API (`docs/ingest.md`, attivi dal 22/12/2026 per scelta
della proprietaria, provenienza ancora da documentare) e i prezzi demo (dati inventati, etichettati,
solo con `DEMO_MODE=true`).
L'aggiornamento automatico da **Open Prices** (Open Food Facts, licenza ODbL) è pronto ma
spento: il 17/12/2026 a Milano c'erano 91 prezzi, nessuno degli ultimi 30 giorni e solo 3
prodotti utili alle nostre ricette; in Langa Astigiana nessun negozio. Evidenze e cosa serve
per accenderlo: [`docs/sources.md`](docs/sources.md#open-prices--open-prices-open-food-facts).
**Esselunga Spesa Online**: attiva nel codice (API anonime del sito, decisione della proprietaria
del 18/12/2026), ma legge solo con quella variabile accesa. Sono i prezzi di un negozio predefinito che il sito non nomina e non
mostra, quindi sono indicativi, e li vede solo chi ha un account. Nessuno li ha confrontati con un negozio: la proprietaria ci ha
rinunciato il 23/12/2026. **Lidl** e le offerte **Eurospin**, misurate il 23/12/2026, danno un prezzo a
3 e a 2 alimenti: adapter non fatti. I prezzi letti dai siti delle catene li vede
solo chi ha un account. Valutazione delle altre catene (Conad, Coop, Carrefour, Lidl, Eurospin, Penny,
Aldi, Pam, MD, In's, Unes, Il Gigante, Tigros, Bennet) e cosa serve:
[`docs/sources.md`](docs/sources.md#catene-della-grande-distribuzione-valutazione-del-18122026).

Operatività (M6): limiti contro gli abusi con risposta `429` e `Retry-After`, pulizia
giornaliera dei dati scaduti (ospiti e account inattivi, sessioni, job, bozze, preventivi non
collegati), `/health/ready` con il controllo del database, log strutturati dei job e comandi
operatore (`pnpm ops providers|provider-status|refresh|coverage|failed-jobs|retry-job|retention`).
Dettagli in [`docs/deploy.md`](docs/deploy.md) e in [`docs/decisions.md`](docs/decisions.md).

</details>

## Configurazione

Tutte le variabili, con default e significato, sono in [`.env.example`](.env.example) e
validate in `apps/api/src/config.ts`. In produzione `APP_ORIGIN` deve essere `https://` e
`DEMO_MODE` è spento salvo richiesta esplicita: il provider demo non può fare da ripiego.
Con M6: `TRUST_PROXY` (solo dietro un proxy che riscrive `X-Forwarded-For`, già impostato in
`compose.prod.yml`), `RATE_LIMIT_ENABLED`, `GUEST_SESSIONS_PER_HOUR` (30, alzato solo negli e2e), `RETENTION_ENABLED`, `PROVIDER_REFRESH_ENABLED`
(spento; vedi `docs/deploy.md` prima di accenderlo), `OFF_LOOKUP_ENABLED` e `OFF_BASE_URL` (Open Food Facts per i
codici a barre: di default spento, `docs/sources.md#open-food-facts--open-food-facts-prodotti`).
`TRANSCRIBE_ENABLED`, `TRANSCRIBER_URL` e `TRANSCRIBER_TOKEN` accendono la voce dei video TikTok
(spenta; vedi `docs/deploy.md`, «La voce dei video»). `VOICE_TOKEN` accende la voce personale dei passi
(spenta; `docs/algoritmi/voce-cucina.md`).

## Accesso con PocketID

Facoltativo: senza queste variabili il sito funziona solo con sessioni ospite e lo dice
nelle Impostazioni; dispense, liste, preferiti, storico e ricette proprie restano chiusi. L'unico modo di accedere è [PocketID](https://pocket-id.org/docs), un
provider OpenID Connect self-hosted che fa entrare solo con le passkey: niente password,
e gli account li crea chi gestisce l'istanza (scelta in `docs/decisions.md`, «Accesso con
PocketID»). Il flusso è OpenID Connect con codice di autorizzazione + PKCE, tutto lato
server: nel browser non arriva nessun token, solo il cookie di sessione `HttpOnly`. Gli
indirizzi di PocketID li leggiamo dal suo documento di discovery
(`<issuer>/.well-known/openid-configuration`) al primo accesso.

1. In PocketID apri **Administration → OIDC Clients → Add OIDC Client**: nome «Boh, fame.»,
   tipo client confidenziale (non «Public Client»), e come **Callback URL**:
   - `https://<dominio>/api/v1/auth/oidc/callback` (produzione, il tuo dominio);
   - `http://localhost:5173/api/v1/auth/oidc/callback` (sviluppo in locale con `pnpm dev`,
     solo se usi la stessa istanza anche per provare).
2. **Create**, poi copia **Client ID** e **Client secret** (il segreto si vede una volta sola).
   Nella scheda **General** puoi accendere **PKCE**: lo mandiamo sempre.
3. Nella scheda **Access** scegli i gruppi che possono entrare (un client creato dall'interfaccia
   parte con nessun gruppo: finché non ne scegli uno non entra nessuno). **All Users** va bene
   solo se l'istanza è tua: su un'istanza condivisa farebbe entrare tutti i suoi utenti.
4. Imposta nell'ambiente dell'API (mai in un file committato, mai in variabili `VITE_*`):

   ```sh
   OIDC_ISSUER=https://id.example.com      # l'APP_URL di PocketID, esatto, senza / finale
   OIDC_CLIENT_ID=...
   OIDC_CLIENT_SECRET=...                  # segreto: solo nell'ambiente del server
   OIDC_NAME=PocketID                      # facoltativa: il nome sul pulsante «Accedi con …»
   AUTH_ALLOWED_EMAILS=tu@example.com      # facoltativa, vedi sotto
   ```

   Vanno impostate tutte e tre o nessuna. In produzione `OIDC_ISSUER` deve essere `https://`.
   `APP_ORIGIN` deve essere esattamente l'origine del sito: l'URI di ritorno è
   `${APP_ORIGIN}/api/v1/auth/oidc/callback` e deve coincidere con quello del punto 1.
   L'API deve raggiungere `OIDC_ISSUER` anche da dentro il suo container.
5. Riavvia l'API. In Impostazioni e nel menu dell'omino compare «Accedi con PocketID».

- **Chi entra** lo decide PocketID: hanno un account solo le persone invitate, e l'accesso al
  client si limita per gruppi (punto 3). È questo il controllo che conta. `AUTH_ALLOWED_EMAILS`
  è un filtro in più, facoltativo: elenco separato da virgole, controllato a ogni accesso. Se
  c'è, serve un'email **verificata**; altrimenti l'esito è «non verificato». Se manca, entra chi
  PocketID lascia passare, anche senza email.
- Attenzione con l'elenco: in PocketID di solito ognuno può cambiare la propria email
  («Allow own account edit»), e con «Emails verified by default» acceso il nuovo indirizzo è
  subito «verificato». Chi ha un account sull'istanza potrebbe allora mettersi un indirizzo
  dell'elenco ed entrare (con un account suo: i dati degli altri restano separati). Se usi
  l'elenco, su PocketID spegni la modifica del proprio account oppure usa la verifica
  dell'email via link, che tiene in sospeso il cambio finché non si conferma.
- Conserviamo solo l'identificativo PocketID dell'utente (`sub`) e l'email, se verificata (per
  mostrare «Accesso come …» e per l'elenco ammessi). Niente nome, foto, gruppi o token: chiediamo
  solo gli ambiti `openid email`.
- L'ID token deve essere firmato con un algoritmo asimmetrico: RS256 (quello di PocketID di
  default) o uno degli altri che PocketID può scegliere per client o dopo una rotazione della
  chiave (PS256, ES256, ES384, ML-DSA-65, ML-DSA-87); accettiamo anche il resto di quelle
  famiglie (RS384/512, PS384/512, ES512, EdDSA, ML-DSA-44). Mai `none` né HS*.
- Gli account si riconoscono dal `sub` di PocketID, che è unico solo dentro la stessa istanza.
  Prima di puntare `OIDC_ISSUER` a un'altra istanza o a un altro provider vanno cancellate le
  righe `pocketid` di `auth_identities`: un `sub` uguale nell'altra istanza aprirebbe l'account
  di un'altra persona (vedi `docs/decisions.md`).
- Un account resta finché lo usi; dopo `ACCOUNT_IDLE_DAYS` giorni senza accessi (default 730,
  due anni) la pulizia giornaliera lo cancella. Ogni browser resta collegato per 90 giorni
  dall'ultima visita. «Esci» chiude solo questo browser; «Cancella account e dati» elimina tutto.

## La chiave AI di ciascuno: TikTok e le pagine senza ricetta

Da TikTok importa solo chi ha un account e ha salvato la **propria** chiave API di Anthropic in
Impostazioni, «Chiave AI». Non c'è una chiave del server: `ANTHROPIC_API_KEY` non si legge più e
nessuno paga per un altro. Progetto e motivi: [`docs/algoritmi/chiavi-ai.md`](docs/algoritmi/chiavi-ai.md).

Chi gestisce il server imposta solo `AI_KEYS_SECRET` nell'ambiente dell'API (almeno 32 caratteri, per
esempio da `openssl rand -hex 32`; segreto, mai nel repository): cifra le chiavi salvate. Senza, i link
TikTok rispondono «non disponibile per ora» e il resto del sito funziona. Se cambia, ognuno riscrive
la sua chiave. L'API deve poter uscire in https verso `api.anthropic.com`.

La didascalia arriva dall'endpoint pubblico oEmbed (`docs/sources.md#tiktok`). La leggono prima le
regole; l'AI (`claude-haiku-5-5`) lavora solo se non bastano: meno di 2 ingredienti, o testo non in
italiano. Le mandiamo solo il testo della didascalia, mai link, video, immagini o dati dell'utente. Un
numero che nella didascalia non c'è si toglie; se la risposta non torna resta la bozza delle regole, e
la revisione dice cosa è successo. Le bozze lette così lo dicono.

La stessa chiave serve per le pagine di «Altri siti» senza i dati della ricetta: l'AI ne legge il testo visibile e
propone una bozza da controllare. Senza chiave restano titolo e foto. Mai per GialloZafferano, né per i siti che nel
`robots.txt` escludono gli agenti AI (`docs/algoritmi/import.md` §3.2). L'AI è permessa solo per queste due fonti
(`sendToAIAllowed` nel registro).

## Test

```sh
eval "$(scripts/dev-env.sh)"
pnpm typecheck
pnpm test          # unit (domain, web) + integrazione API su PostgreSQL vero
pnpm build
pnpm test:e2e      # Playwright contro la build di produzione
```

I test d'integrazione creano un database temporaneo per file e lo eliminano alla fine.
Gli E2E avviano anche un finto provider OpenID (`tests/e2e/fake-oidc.mjs`, al posto di PocketID)
e un finto TikTok oEmbed nel server di fixture: nessun test parla con servizi esterni. La voce dei
video si prova con il vero servizio `transcriber` e strumenti finti al posto di ffprobe, ffmpeg e
whisper-cli (`apps/api/test/fake-media.ts`, `tests/e2e/fake-transcriber.mjs`), su file sintetici
di pochi byte: nessun video vero, nessun modello.
Per gli E2E: `E2E_PORT` sceglie la porta del server di prova (default 4173). Il browser si scarica una
volta con `pnpm exec playwright install chromium`, anche su Drago Bianco: lì `PLAYWRIGHT_BROWSERS_PATH`
non va impostata, perché la cartella della macchina non ha la versione di Playwright del progetto.

## Produzione

Il sito gira su Drago Nero (`https://bohfame.bia3ia.com`): ogni push su `main` (tranne quelli di soli documenti o test) lo pubblica con
`.github/workflows/deploy.yml`. Come funziona: [`docs/deploy.md`](docs/deploy.md).

Per un VPS qualsiasi, il deploy usa Docker Compose (`compose.prod.yml`) con quattro servizi:

- l'immagine dell'app (`Dockerfile`);
- PostgreSQL;
- Caddy, che si occupa dell'HTTPS automatico;
- i backup notturni del database.

Un quinto, `transcriber` (la stessa immagine), parte solo con la voce dei video accesa.

```sh
cp deploy/env.prod.example .env   # dominio e password del database
docker compose -f compose.prod.yml up -d --build
```

Guida completa, con aggiornamenti, backup e ripristino: [`docs/deploy.md`](docs/deploy.md).

## Struttura

| Percorso | Contenuto |
| --- | --- |
| `apps/web` | Sito React (Vite, React Router, TanStack Query, CSS Modules) |
| `apps/api` | API Hono: rotte, sessioni, sicurezza, adapter dei provider |
| `packages/contracts` | Schemi Zod condivisi tra sito e API |
| `packages/domain` | Logica pura: quantità, unità, denaro (niente React, DB o HTTP) |
| `packages/db` | Schema Drizzle, migrazioni SQL, seed |
| `tests/e2e` | Percorsi nel browser |
| `docs` | Specifica, decisioni, fonti |
