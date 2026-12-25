# Una voce personale per i passi

La parte 2 di «Leggi i passi». La parte 1 legge i passi con la voce del dispositivo. Qui si descrive come
sentirli con **una voce personale**: l'audio si genera altrove e si carica sul sito. **La parte del sito è costruita**
e resta spenta finché manca la chiave `VOICE_TOKEN`; il generatore non sta in questo repository. I numeri sono scelte
che si possono cambiare (`VOICE_LIMITS` in `packages/contracts/src/voice.ts`), salvo dove c'è scritto che ha deciso la
proprietaria. In fondo ci sono le cose ancora da fare e la prova dei comandi a voce, che non sono stati fatti.

## In breve

1. **Il sito non chiama nessuno.** Chi genera chiede al sito quali testi mancano e carica i file.
2. **Si genera solo quello che serve**, una volta sola e con un tetto.
3. **Se un audio manca, legge il dispositivo.** Chi cucina non aspetta e non vede errori. Se il dispositivo non ha una voce
   italiana, le registrazioni si sentono lo stesso e, quando mancano, la pagina lo dice.
4. **La sente chiunque abbia fatto l'accesso** (decisione della proprietaria, 23/12/2026), mai chi è anonimo.

## Un testo, un audio

- Il testo è quello **preparato** per la lettura (unità e frazioni in parole), lo stesso della voce del dispositivo.
- La chiave è lo SHA-256, in esadecimale, di `versione della voce` + a capo + `testo preparato`. Un passo modificato ha una chiave nuova e rigenera solo
  quello; due passi uguali, anche di ricette diverse, usano lo stesso file; una voce nuova non si mischia alla vecchia.
- «Passo 3.» e il nome della sezione sono testi a parte: così il numero del passo non cambia la chiave.
- Il passo si sente **tutto con la stessa voce**: se manca un pezzo, legge il dispositivo. I nomi dei timer sono liberi e
  restano sempre alla voce del dispositivo.
- Browser e API preparano il testo con lo stesso codice (`packages/domain/src/cooking/step-voice.ts`): se fossero due, le
  chiavi non combacerebbero e l'audio non si troverebbe mai.

## Quali testi

Mai tutto il catalogo. Un testo entra in coda solo se la sua ricetta è, in quest'ordine:

1. in calendario nei prossimi 14 giorni, la più vicina per prima;
2. aperta in modalità cucina con «Leggi i passi» acceso: la pagina chiede l'audio, non c'è, e il sito lo segna;
   se la pagina resta aperta lo richiede da sola, al massimo una volta al minuto, senza ricaricarla;
3. fra le preferite di qualcuno.

Se la ricetta esce da questi casi prima del suo turno, esce anche dalla coda. Entrano solo le ricette di cui il sito
può mostrare i passaggi. **Le ricette private restano fuori**, anche in calendario e anche per chi le ha scritte: il testo
uscirebbe dal sito. Se una ricetta pubblica diventa privata, il suo audio non si serve più da quel momento e si cancella
come gli orfani.

Una richiesta della modalità cucina vale 14 giorni dall'ultima volta che qualcuno apre la ricetta. Il sito segna la ricetta e quando, non chi l'ha aperta.

## Come parlano

Lo schema è quello di `docs/ingest.md`: una chiave dedicata, `404` se la chiave manca o è sbagliata, ripetere
non duplica niente. La chiave è **diversa** da quella dei prezzi e permette solo queste tre cose:

| Richiesta | Indirizzo | Risposta |
| --- | --- | --- |
| C'è lavoro per questa versione della voce? | `POST /api/v1/voice/next` | Vuota (`204`) se non ce n'è; altrimenti i testi in ordine, entro il tetto rimasto |
| Ecco l'audio di questa chiave | `PUT /api/v1/voice/audio/<chiave>` | Salvato; se c'era già, resta quello di prima e la risposta è la stessa |
| Questo testo non è riuscito | `POST /api/v1/voice/failures/<chiave>` | Contato |

L'elenco contiene solo chiave, testo e ordine: né titolo, né ricetta, né persone, né date. Il sito accetta solo chiavi che ha
chiesto lui e controlla da sé formato, durata e peso.

Ogni richiesta porta `Authorization: Bearer <VOICE_TOKEN>`.

```sh
curl -sS https://bohfame.bia3ia.com/api/v1/voice/next \
  -H "Authorization: Bearer $VOICE_TOKEN" -H 'Content-Type: application/json' -d '{"voiceVersion":"v1"}'
# 200 {"texts":[{"key":"<64 cifre esadecimali>","text":"Passo 1.","order":1}]}   oppure 204, senza corpo

ffmpeg -i voce.wav -vn -map_metadata -1 -ac 1 -c:a aac -b:a 64k -movflags +faststart voce.m4a

curl -sS -X PUT "https://bohfame.bia3ia.com/api/v1/voice/audio/$KEY" \
  -H "Authorization: Bearer $VOICE_TOKEN" -H 'Content-Type: audio/mp4' --data-binary @voce.m4a
# 200 {"key":"…","saved":true}

curl -sS -X POST "https://bohfame.bia3ia.com/api/v1/voice/failures/$KEY" -H "Authorization: Bearer $VOICE_TOKEN"
# 200 {"key":"…","failures":1,"stopped":false}
```

`voiceVersion`: da 1 a 40 lettere, cifre, punti, trattini e trattini bassi. Va cambiata quando cambia la voce.

| Stato | Quando | Cosa fare |
| --- | --- | --- |
| `404` | Chiave d'accesso mancante, sbagliata o non impostata sul sito; chiave del testo mai chiesta | Controllare la chiave d'accesso; scartare il file |
| `409` | I 300 MB sono finiti | Fermarsi |
| `413` | File sopra 1 MB | Contato come errore: aspettare la prossima richiesta |
| `422` | Corpo sbagliato, o audio che non va: il motivo è in `error.fieldErrors.audio` | Lo stesso; non serve segnalarlo anche come errore |
| `429` | Più di 300 richieste al minuto | Aspettare i secondi di `Retry-After` |

## Non sprecare risorse

Vincolo della proprietaria (23/12/2026). Il sito lo fa rispettare così:

- **Un tetto**: consegna testi per 10 minuti di audio a richiesta e 20 al giorno. Il resto aspetta. Il conto lo tiene il sito,
  così chi genera non lo azzera ripartendo.
- **Il conto è una stima**, 14 caratteri al secondo, fatta alla consegna: un testo riconsegnato conta di nuovo.
- **Una prenotazione**: i testi consegnati restano riservati per un'ora, e nessun'altra richiesta li riceve. Se scade senza
  risposta, vale come un errore del primo di quei testi: chi genera va in ordine, quindi è lì che si è fermato.
- **Dopo 3 errori sullo stesso testo smette di chiederlo.** Ricomincia solo se cambiano il testo o la versione della voce.
  Gli errori si contano una volta per consegna. Un passo con un pezzo rinunciato o troppo lungo non si chiede più, nemmeno
  negli altri pezzi: lo leggerebbe comunque il dispositivo.

## Quanto audio

Stime, non misure. Un passo medio di 200 caratteri, letto a circa 14 caratteri al secondo, dura 15 secondi; con 8 passi
una ricetta fa **circa 2 minuti**. Da ricontrollare sui testi veri.

| Situazione | Ricette nuove | Audio |
| --- | --- | --- |
| Uso normale, 3–5 persone | 5 a settimana | 10 minuti a settimana, **circa 1 minuto e mezzo al giorno** |
| Settimana piena | 14 a settimana | 28 minuti, 4 al giorno |
| Accensione, con 30 ricette già in lista | 30 in una volta | 60 minuti: 3 giorni con il tetto di 20 |

In un uso normale quasi tutte le richieste trovano la risposta vuota: le ricette ripetute non costano niente.

## File e spazio

- **Dove**: nel database, tabella `voice_audio`. È l'unica cosa che la produzione conserva e copia ogni notte, quindi non
  servono volumi nuovi. I backup crescono al massimo di altri 300 MB ciascuno, e tengono l'audio cancellato fino alla loro scadenza.
- **Il controllo del file** (`apps/api/src/voice/m4a.ts`) legge le tabelle dell'MP4: una sola traccia, AAC-LC, mono, e la durata
  contata dai campioni, non quella dichiarata. Non decodifica l'audio.
- **Un solo formato: AAC in `.m4a`**, mono, 64 kbit/s, che va anche sui Safari vecchi. Opus peserebbe la metà, ma Safari lo
  legge solo in alcuni contenitori e versioni: due file per testo non valgono lo spazio risparmiato. Da riprovare su un iPhone.
- Limiti per file: 2 minuti e 1 MB. Un testo più lungo resta alla voce del dispositivo.
- A 64 kbit/s un minuto pesa circa 0,5 MB, quindi una ricetta circa 1 MB. **Tutte le 140 ricette farebbero circa 140 MB**: è
  il massimo, perché se ne genera solo una parte. Tetto complessivo: 300 MB, poi il sito non chiede altro.
- **Orfani**: un audio che nessun passo attuale usa si cancella dopo 30 giorni, così annullare una modifica non lo rigenera.
  Quelli di una versione vecchia della voce si cancellano quando tutti i passi che li usano, in ogni ricetta, hanno l'audio
  nuovo per intero, o 30 giorni dopo l'ultima richiesta di quella versione: un passo si sente in una versione sola.

## Chi può ascoltare

**Deciso dalla proprietaria il 23/12/2026: chiunque abbia fatto l'accesso.** Gli anonimi mai, e nemmeno gli ospiti, che
hanno una sessione ma non un account: per loro legge il dispositivo.

- Una voce si può copiare. I file si servono solo con una sessione valida di un account, controllata a ogni richiesta:
  nessun link pubblico, nessun link firmato che funzioni fuori dalla sessione, nessuna copia in cache condivise.
- Chi ascolta deve poter vedere la ricetta. Una richiesta non permessa risponde `404`, come un audio che non c'è.
- Questo non impedisce a chi ha l'accesso di registrare quello che sente.
- La proprietaria può cancellare tutto l'audio con un comando solo (`ops voice-delete-all --yes`), e la chiave si può cambiare
  senza toccare il resto. Per spegnere davvero va tolta prima la chiave, altrimenti chi genera ricomincia.

## Nella pagina

Il lettore è già un pezzo a parte (`apps/web/src/features/cook/reader.ts`): legge, annuncia, si ferma, dice in che stato è.
Il lettore dei file (`personal-reader.ts`) segue la stessa interfaccia e passa la mano a quello del dispositivo quando manca
un audio o la rete, o se il file non parte: il passo ricomincia da capo, tutto con la voce del dispositivo. Il file si
aspetta al massimo 2 secondi. Mentre si ascolta un passo si scarica solo quello dopo.

- La pagina scarica ogni file intero con la sessione e lo suona dalla memoria: niente richieste a pezzi (`Range`).
- **La voce italiana del dispositivo non serve** (corretto il 23/12/2026). Se manca, se non si conosce ancora o se il browser non sa
  leggere, chi ha l'accesso sente comunque le registrazioni e la richiesta parte lo stesso, quindi la ricetta entra in coda. Un
  passo che nessuno può leggere resta muto, ma una riga dice perché: l'audio non è ancora pronto; la ricetta non ne ha (`404`,
  per esempio se è privata); non si riesce a scaricarlo; il file non è partito. Dopo 2 secondi senza file la pagina dice che lo sta
  aspettando e lo suona appena arriva. Se la voce del dispositivo compare dopo, legge lei quel passo dall'inizio.
- Senza la voce del dispositivo i nomi dei timer non si dicono: restano il suono e l'avviso scritto.

## Ancora da fare

- **Una scelta per le ricette private**: chi ne possiede una potrebbe accettare che il suo testo esca dal sito. Va deciso dove
  sta l'interruttore; spegnerlo dovrà togliere i testi dalla coda e cancellare l'audio che nessun'altra ricetta usa.
- Provare un file su iPhone e Android veri. Il controllo del formato ha accettato un file fatto da ffmpeg (23/12/2026); i test
  usano file sintetici e muti, scritti a mano.
- Misurare i testi veri: quanti caratteri al secondo, quanto pesa una ricetta.

## Comandi a voce: provati, non fatti

Prova del 23/12/2026: dire «avanti», «indietro», «ripeti» e «ferma» in modalità cucina, senza che l'audio lasci il
telefono. **Non supera il criterio, quindi l'interfaccia non c'è.** Il punto debole sono i falsi «avanti», peggiori di un
comando mancato.

### Le vie

| Via | Esito |
| --- | --- |
| Riconoscimento del browser sul dispositivo (`processLocally`) | Secondo i dati di MDN c'è su Chrome, Edge e Firefox da computer, non sui telefoni |
| Riconoscimento del browser normale | Su alcuni browser manda l'audio a un servizio esterno: non provato, lo decide la proprietaria |
| sherpa-onnx, parole chiave | Nessun modello italiano fra quelli pubblicati |
| **Vosk nel browser** (`vosk-browser` 0.0.8, `vosk-model-small-it-0.22`) | L'unica provata |

Motore e modello di Vosk hanno licenza Apache 2.0. L'ultima versione del pacchetto su npm è del 2022.

### Come

Audio sintetico, due voci italiane, in Chromium su un computer: pulito e con rumore di cucina finto, a 15 dB e a 5 dB
sotto la voce. Il motore conosce i quattro comandi e un centinaio di parole «esca», che assorbono quelle simili. Un comando
vale solo se è una parola sola con silenzio prima e dopo. Senza le esche circa metà delle frasi comuni diventava un comando.

Regola e criterio sono stati fissati prima dell'ultima prova, fatta su parole e frasi nuove. Il criterio: almeno il 90% dei
comandi riconosciuti, pulito e a 15 dB, e al massimo un falso «avanti».

### Risultati dell'ultima prova

| | Pulito | Rumore a 15 dB | Rumore a 5 dB |
| --- | --- | --- | --- |
| Comandi riconosciuti | 127 su 128 | 117 su 128 | 91 su 128 |
| Comandi scambiati fra loro | 0 | 0 | 0 |
| Falsi comandi, 100 parole isolate | 3, di cui 2 «avanti» | 2, di cui 2 «avanti» | 4, di cui 2 «avanti» |
| Falsi comandi, 160 frasi di cucina | 1, di cui 1 «avanti» | 1, di cui 1 «avanti» | 3, di cui 2 «avanti» |

- **10 falsi «avanti» in circa 37 minuti di audio con parole e frasi**, pause comprese: 6 dalla parola «Amanti», 3 da «Avanti, entra pure, è aperto» e 1 da
  «Avanti e indietro tutto il giorno». Una parola quasi uguale si può aggiungere alle esche; un «avanti» vero detto a
  un'altra persona, seguito da una pausa, non si distingue.
- Nessun falso comando in 6 minuti di solo rumore e, in una prova precedente, in 78 passi di ricette letti ad alta voce.
- **Peso**: circa 50 MB da scaricare e circa 500 MB di memoria per la pagina.
- **Tempi**: la risposta arriva circa 0,8 secondi dopo la parola. Il processore lavora per il 16% del tempo dell'audio, su
  un computer: su un telefono di più, per tutta la ricetta.

### Non provato

Un telefono vero, Safari, una cucina vera, voci vere, l'altoparlante che legge mentre il microfono ascolta.

### Se si riprova

Un comando di due parole, per esempio una parola di richiamo prima di «avanti», dovrebbe ridurre i falsi: è un'ipotesi, non
misurata. Prima dell'interfaccia va comunque provata la memoria su un telefono medio.

## Comandi a voce: seconda prova (25/12/2026)

La proprietaria ha chiesto di riprovare: «avanti», «indietro», «ripeti» e poco altro, senza che l'audio esca dal dispositivo.
Questa parte è solo la prova: nessuna interfaccia.

### Il criterio, scritto prima di misurare

Deciso su delega della proprietaria, 25/12/2026. Non si abbassa dopo aver visto i numeri. Una via passa solo se rispetta **tutte**
le righe, in una sola esecuzione finale su materiale mai usato per scegliere regole, parole o soglie. Se dopo quell'esecuzione
si cambia qualcosa, serve materiale nuovo.

| Che cosa | Limite |
| --- | --- |
| L'audio | Mai salvato e mai inviato, nemmeno al nostro server. Se il browser non lo garantisce, la via non passa |
| Dove funziona | Su un telefono, con l'italiano: in cucina si usa quello |
| Comandi riconosciuti, audio pulito | almeno il 90% |
| Comandi riconosciuti, rumore finto da cucina 15 dB sotto la voce | almeno il 90% |
| Falsi comandi in almeno 37 minuti di parole e frasi che non sono comandi | al massimo 1, di qualunque comando |
| Falsi comandi in almeno 37 minuti di parlato vero con licenza aperta | al massimo 1 |
| Falsi comandi mentre il sito legge i passi, anche quando il testo contiene i comandi per intero | 0 |
| Da scaricare, la prima volta | al massimo 60 MB |
| Memoria in più, nel momento peggiore, rispetto alla stessa pagina senza ascolto | al massimo 300 MB |
| Processore, mentre qualcuno parla di continuo | al massimo il 15% di un core di questa macchina |
| Risposta dopo la fine del comando | al massimo 1,5 secondi, valore mediano |
| Licenze di codice, pesi e dati che vincolano i pesi | permettono il nostro uso e di servirli dal sito. «Non commerciale» o «non chiaro» non passa |

I limiti di peso sono una stima ragionata, non una misura su un telefono:

- **60 MB**: è quanto Chrome dichiara per un suo pacchetto di lingua. Si scarica una volta sola, dopo un tocco, in circa 25
  secondi a 20 Mbit/s.
- **300 MB**: un telefono medio ha 4-6 GB di memoria e ne lascia libera una parte piccola. Una pagina che cresce molto è la prima
  che il sistema chiude, e in cucina vorrebbe dire perdere i timer a metà ricetta.
- **15%**: supponiamo che un core di telefono medio sia circa tre volte più lento di questo. Diventa quasi metà di un core, per
  tutta la ricetta e con lo schermo acceso: oltre, batteria e calore si sentono.

L'audio e gli script della prova del 23/12/2026 non sono stati conservati: il materiale di oggi è rifatto con la stessa
composizione (parole isolate e frasi di cucina, pulite e con rumore a 15 e a 5 dB) e comprende le frasi che allora avevano
sbagliato. I numeri delle due prove quindi si somigliano, ma non sono confrontabili uno a uno.

### La configurazione congelata e la prova finale, scritte prima di eseguirla

Provata e regolata solo sul materiale di messa a punto (due voci italiane, sedici con accento straniero, 76 parole e frasi, la
parte `dev` di FLEURS). Da qui non si tocca più:

- Vosk nel browser, in un worker, con il modello italiano piccolo ridotto alle parole che servono; parola di richiamo
  **«dispensa»** più «avanti», «indietro» o «ripeti»; circa mille parole comuni come esche; la coppia deve stare da sola,
  con un silenzio prima (0,2 s) e uno dopo (0,3 s).
- Impronte SHA-256 (prime 16 cifre): worker `a533b72a63e46e21`, grammatica `dd283cbe42d3aaa7`, `vosk.wasm` `b1e47a9d967e843e`, grafo `58f18eb0fcd80f51`, testi `ad209365d73f5a5a`, generatore `11e18629910dbb61`.

La prova finale usa voci, frasi e registrazioni mai sentite prima dal sistema, una volta sola, dentro Chromium:

1. **Comandi**: 120 (72 da tre voci italiane, 48 da otto voci con accento straniero), puliti e con rumore a 15 dB. Il verdetto è sul
   totale; i due gruppi si riportano anche separati. In più, solo per informazione: 5 dB, e 15 dB con l'eco di una stanza.
2. **Parole e frasi che non sono comandi**: 250 testi, puliti, a 15 e a 5 dB, più di 37 minuti. Il verdetto è su questo primo giro; un secondo
   giro con le voci scambiate si riporta a parte.
   *Corretto dopo aver generato l'audio e prima di eseguire la prova:* il primo giro dura 36,8 minuti, meno dei 37 promessi. Il
   verdetto passa quindi sui due giri insieme (73,5 minuti), sempre con al massimo un comando falso in tutto: è più severo.
3. **Parlato vero**: la parte `test` di FLEURS in ordine di nome di file. Il verdetto è sui primi 42 minuti; il resto (altre due ore e
   mezza circa) si riporta a parte.
4. **Il sito che legge**: 16 testi di passo, quasi tutti con comandi interi dentro, letti da tre voci, forti e piano, con l'eco della
   stanza e un ritardo casuale fino a 0,35 s; senza protezione e con l'ascolto in pausa (la pausa parte fino a 0,25 s dopo
   il suono e dura 1 s oltre la fine). Dopo ogni lettura una persona dà un comando, che deve essere sentito.
5. **Peso**: memoria e processore durante il parlato vero; risposta in tempo reale sui comandi.

### Prima prova finale: non passa

Eseguita una volta, il 25/12/2026, con la configurazione congelata qui sopra. **Il verdetto è negativo**: una riga su dodici è
fuori, e basta quella.

| Che cosa | Limite | Misurato | |
| --- | --- | --- | --- |
| Comandi, audio pulito | 90% | 115/120, 95,8% (voci italiane 72/72, con accento straniero 43/48) | sì |
| Comandi, rumore a 15 dB | 90% | 113/120, 94,2% (72/72 e 41/48) | sì |
| Falsi comandi, parole e frasi che non sono comandi | 1 in almeno 37 minuti | **10 in 73,5 minuti** (4 nel primo giro, 6 nel secondo) | **no** |
| Falsi comandi, parlato vero (FLEURS `test`) | 1 in almeno 37 minuti | 0 in 42 minuti; 0 anche in tutti i 218 minuti | sì |
| Falsi comandi mentre il sito legge, con la pausa | 0 | 0 su 96 letture (senza la pausa: 39) | sì |

I dieci falsi vengono da cinque frasi, tutte sotto rumore (6 a 15 dB, 4 a 5 dB, nessuno sull'audio pulito): «Dispensa davanti e
giardino dietro», «Lascia un po' di spazio indietro», «Dopo la dispensa andiamo avanti con il dolce», «La dispensa si ripete uguale
ogni anno», «La dispensa va avanti ancora per due pagine». Le ultime tre e la prima contengono la parola di richiamo apposta.

### La seconda prova finale, scritta prima di eseguirla

Il criterio permette un altro tentativo solo con materiale nuovo. **È l'ultimo**: se non passa, la via 2 è bocciata. Il criterio non
cambia, e il risultato negativo di prima resta scritto qui sopra.

**Perché sbagliava.** Con il rumore il riconoscitore salta le parole che non capisce («la», «andiamo», «con il dolce»): per lui la coppia
sta da sola anche in mezzo a una frase. **Che cosa cambia:**

- il silenzio intorno alla coppia si controlla anche sul suono: nei 0,35 secondi prima e dopo, il livello tra 100 e 900 Hz deve stare
  almeno 10 dB sotto quello della coppia. Si tengono solo i livelli (un numero ogni 20 ms), mai il suono;
- tra richiamo e comando al massimo 0,6 s (era 1,5);
- «davanti», «dietro», «ripete» e simili non valgono più come comandi: non avevano mai aiutato a riconoscerne uno vero.

La soglia è scelta sul materiale della prima prova, ormai consumato, più 1.020 frasi difficili (12 frasi per 17 voci in cinque condizioni):
tra 8 e 12 dB il risultato quasi non cambia. Su quel materiale restano 4 falsi, quasi tutti su «La dispensa si ripete uguale ogni anno». Il
prezzo: con un rumore molto forte (5 dB) smette quasi del tutto di rispondere, invece di sbagliare.

**Materiale**, stessa composizione della prima prova, una sola esecuzione dentro Chromium:

1. 120 comandi (72 e 48), puliti, a 15, 10 e 5 dB, e a 15 dB con eco. Verdetto sui primi due. Le otto voci con accento straniero sono nuove,
   estratte a sorte; le tre voci italiane sono le stesse di prima, perché altre con licenza aperta non ne abbiamo, con velocità nuove.
2. 253 parole e frasi nuove, scritte prima di questa messa a punto e più difficili (25 frasi con «dispensa» o «dispense» invece di 17 testi),
   pulite, a 15 e a 5 dB, in due giri. Verdetto sui due giri insieme: almeno 37 minuti, al massimo un falso.
3. Parlato vero: registrazioni di FLEURS `train` mai usate. Verdetto sui primi 42 minuti, il resto a parte.
4. 16 testi di passo nuovi letti dal sito, come nella prima prova. Verdetto: 0 falsi con la pausa.
5. Peso durante il parlato vero e risposta in tempo reale sui comandi puliti.

Impronte SHA-256 (prime 16 cifre): worker `346efe4bfb28a962`, testi `6802b0a1565332db`, generatore `0f6fb48800c687ca`;
grammatica, `vosk.wasm` e grafo sono quelli di prima.
