# Una voce personale per i passi

Progetto della parte 2 di «Leggi i passi». La parte 1 c'è già: in modalità cucina i passi si sentono con la
voce del dispositivo. Qui si descrive come sentirli con **una voce personale**: l'audio si genera altrove e si
carica sul sito. **Niente di questa pagina è ancora costruito.** I numeri sono proposte, salvo dove c'è scritto
che ha deciso la proprietaria. In fondo c'è la prova dei comandi a voce, che non sono stati fatti.

## In breve

1. **Il sito non chiama nessuno.** Chi genera chiede al sito quali testi mancano e carica i file.
2. **Si genera solo quello che serve**, una volta sola e con un tetto.
3. **Se un audio manca, legge il dispositivo.** Chi cucina non aspetta e non vede errori.
4. **La sente chiunque abbia fatto l'accesso** (decisione della proprietaria, 23/12/2026), mai chi è anonimo.

## Un testo, un audio

- Il testo è quello **preparato** per la lettura (unità e frazioni in parole), lo stesso della voce del dispositivo.
- La chiave è `hash(testo preparato + versione della voce)`. Un passo modificato ha una chiave nuova e rigenera solo
  quello; due passi uguali, anche di ricette diverse, usano lo stesso file; una voce nuova non si mischia alla vecchia.
- «Passo 3.» e il nome della sezione sono testi a parte: così il numero del passo non cambia la chiave.
- Il passo si sente **tutto con la stessa voce**: se manca un pezzo, legge il dispositivo. I nomi dei timer sono liberi e
  restano sempre alla voce del dispositivo.

## Quali testi

Mai tutto il catalogo. Un testo entra in coda solo se la sua ricetta è, in quest'ordine:

1. in calendario nei prossimi 14 giorni, la più vicina per prima;
2. aperta in modalità cucina con «Leggi i passi» acceso: la pagina chiede l'audio, non c'è, e il sito lo segna;
3. fra le preferite di qualcuno.

Se la ricetta esce da questi casi prima del suo turno, esce anche dalla coda. Entrano solo le ricette di cui il sito
può mostrare i passaggi. **Le ricette private restano fuori**, anche in calendario, finché chi le possiede non accende una
scelta esplicita per quella ricetta: il testo uscirebbe dal sito. Spegnerla toglie i testi dalla coda e cancella l'audio che
nessun'altra ricetta usa.

## Come parlano

Lo schema è quello di `docs/ingest.md`: una chiave dedicata, `404` se la chiave manca o è sbagliata, ripetere
non duplica niente. La chiave è **diversa** da quella dei prezzi e permette solo queste tre cose:

| Richiesta | Risposta |
| --- | --- |
| C'è lavoro per questa versione della voce? | Vuota (`204`) se non ce n'è; altrimenti i testi in ordine, entro il tetto rimasto |
| Ecco l'audio di questa chiave | Salvato; se c'era già, resta quello di prima e la risposta è la stessa |
| Questo testo non è riuscito | Contato |

L'elenco contiene solo chiave, testo e ordine: né titolo, né ricetta, né persone, né date. Il sito accetta solo chiavi che ha
chiesto lui e controlla da sé formato, durata e peso.

## Non sprecare risorse

Vincolo della proprietaria (23/12/2026). Il sito lo fa rispettare così:

- **Un tetto**: consegna testi per 10 minuti di audio a richiesta e 20 al giorno. Il resto aspetta. Il conto lo tiene il sito,
  così chi genera non lo azzera ripartendo.
- **Una prenotazione**: i testi consegnati restano riservati per un'ora, e nessun'altra richiesta li riceve.
- **Dopo 3 errori sullo stesso testo smette di chiederlo.** Ricomincia solo se cambiano il testo o la versione della voce.

## Quanto audio

Stime, non misure. Un passo medio di 200 caratteri, letto a circa 14 caratteri al secondo, dura 15 secondi; con 8 passi
una ricetta fa **circa 2 minuti**. Da ricontrollare sui testi veri prima di costruire.

| Situazione | Ricette nuove | Audio |
| --- | --- | --- |
| Uso normale, 3–5 persone | 5 a settimana | 10 minuti a settimana, **circa 1 minuto e mezzo al giorno** |
| Settimana piena | 14 a settimana | 28 minuti, 4 al giorno |
| Accensione, con 30 ricette già in lista | 30 in una volta | 60 minuti: 3 giorni con il tetto di 20 |

In un uso normale quasi tutte le richieste trovano la risposta vuota: le ricette ripetute non costano niente.

## File e spazio

- **Un solo formato: AAC in `.m4a`**, mono, 64 kbit/s, che va anche sui Safari vecchi. Opus peserebbe la metà, ma Safari lo
  legge solo in alcuni contenitori e versioni: due file per testo non valgono lo spazio risparmiato. Da riprovare su un iPhone.
- Limiti per file: 2 minuti e 1 MB. Un testo più lungo resta alla voce del dispositivo.
- A 64 kbit/s un minuto pesa circa 0,5 MB, quindi una ricetta circa 1 MB. **Tutte le 140 ricette farebbero circa 140 MB**: è
  il massimo, perché se ne genera solo una parte. Tetto complessivo: 300 MB, poi il sito non chiede altro.
- **Orfani**: un audio che nessun passo attuale usa si cancella dopo 30 giorni, così annullare una modifica non lo rigenera.
  Quelli di una versione vecchia della voce si cancellano quando il testo ha l'audio nuovo, o dopo 30 giorni.

## Chi può ascoltare

**Deciso dalla proprietaria il 23/12/2026: chiunque abbia fatto l'accesso.** Gli anonimi mai, e nemmeno gli ospiti, che
hanno una sessione ma non un account: per loro legge il dispositivo.

- Una voce si può copiare. I file si servono solo con una sessione valida di un account, controllata a ogni richiesta:
  nessun link pubblico, nessun link firmato che funzioni fuori dalla sessione, nessuna copia in cache condivise.
- Chi ascolta deve poter vedere la ricetta. Una richiesta non permessa risponde `404`, come un audio che non c'è.
- Questo non impedisce a chi ha l'accesso di registrare quello che sente.
- La proprietaria può cancellare tutto l'audio con un comando solo, e la chiave si può cambiare senza toccare il resto.

## Nella pagina

Il lettore è già un pezzo a parte (`apps/web/src/features/cook/reader.ts`): legge, annuncia, si ferma, dice in che stato è.
Il lettore dei file segue la stessa interfaccia e passa la mano a quello del dispositivo quando manca un audio o la rete.
Il passo dopo si può scaricare mentre si ascolta questo.

## Prima di costruire

Misurare i testi veri; provare un file su iPhone e Android; decidere dove sta l'interruttore per le ricette private.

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
