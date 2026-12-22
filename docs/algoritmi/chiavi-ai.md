# Chiavi AI personali

Progetto, scritto prima del codice (22/12/2026). Serve a #36. Completa `import.md`: ne supera la
decisione 12 («L'AI per TikTok») e mette in pratica il controllo dei numeri del suo §5.3.

**Decisione della proprietaria, 22/12/2026**, parole sue:

> PEr quanto riguarda i video di tiktok, io farei che serve effettivamente una chiave di un ai, e
> noi nella ui scriviamo che dalle impostazioni devono inserire una chiave AI per poter usare la
> modalitá tiktok. Se no, niente modalitá tiktok. E gli diamo un campo nelle impostazioni in cui
> metterla... mica posso dargli la mia.

Quindi: ognuno usa la **sua** chiave, salvata nelle Impostazioni. Senza, niente import da TikTok.
La chiave del server (`ANTHROPIC_API_KEY`) sparisce: nessuno paga mai per un altro.

Tutte le scelte qui sotto sono *decise su delega della proprietaria, 22/12/2026, si può cambiare*.

## 1. Di chi è la chiave

- È di un **account**. Un ospite deve prima accedere: la sua sessione scade, e una chiave che costa
  soldi non deve restare legata a un cookie.
- Una riga per account e fornitore. Per ora il fornitore è uno, Anthropic; la colonna `provider` e
  l'interfaccia `AiProvider` (`verify`, `extractCaption`, `extractPage`) lasciano posto ad altri.
- Non si condivide con una casa, una stanza o un'altra persona.

## 2. Come si conserva

Tabella `ai_provider_keys`, solo aggiunta:

| Colonna | Cosa |
| --- | --- |
| `principal_id` | l'account; cancellarlo cancella la riga (`on delete cascade`) |
| `provider` | `anthropic`; unico insieme a `principal_id` |
| `ciphertext`, `iv`, `auth_tag` | AES-256-GCM, IV casuale di 12 byte nuovo a ogni scrittura |
| `key_version` | versione della derivazione, oggi 1 |
| `last4` | gli ultimi 4 caratteri, da mostrare |
| `status` | `ok` o `refused` (rifiutata dal fornitore dopo il salvataggio) |
| `saved_at` | quando è stata scritta l'ultima volta |

- La chiave di cifratura si deriva con HKDF-SHA256 da **`AI_KEYS_SECRET`** (almeno 32 caratteri,
  facoltativa; la genera la macchina, 64 caratteri esadecimali). Non sta nel database: un backup da
  solo non basta a leggere le chiavi.
- I dati autenticati (AAD) sono account, fornitore e versione: una riga copiata su un altro account
  non si decifra.
- **Segreto cambiato o sbagliato**: la riga non si legge più. Si comporta come «chiave da
  riscrivere», mai come un errore 500.
- L'API risponde solo fornitore, ultimi 4 caratteri, data e stato. La chiave non finisce in log,
  errori, registro delle modifiche, job, esportazione dei dati o variabili `VITE_*`. Il job
  dell'import non la porta con sé: quando parte legge e decifra quella di chi possiede l'elemento.
- Unendo un ospite a un account, un'eventuale riga dell'ospite si cancella (è legata a lui dall'AAD).

## 3. Salvare e togliere

- `GET /me/ai-key`, `PUT /me/ai-key` `{ provider, key }`, `DELETE /me/ai-key`. Solo account.
- Prima di salvare il server **prova la chiave** chiedendo al fornitore la scheda del modello
  (`GET /v1/models/{id}`): è gratis e dice anche se quella chiave può usare il modello. Rifiutata:
  non si salva, 422 sul campo. Fornitore che non risponde: non si salva, 503 «riprova». Così
  «Chiave salvata» vuol dire sempre che funzionava in quel momento. Il credito non si può
  controllare gratis: lo si scopre al primo uso, e lo si dice allora.
- La prova si fa fuori da ogni transazione. Poi una scrittura sola (`insert … on conflict do
  update`), con il blocco sulla riga dell'account prima di quella della chiave: salvataggi e
  cancellazioni insieme danno l'ultimo arrivato, mai una riga a metà.
- Al massimo 10 salvataggi all'ora per account, contati anche quando la chiave è sbagliata: il
  campo non deve servire a provare chiavi trovate in giro.

## 4. La regola su TikTok

La controlla il **server**, prima di ogni richiesta a TikTok e di ogni bozza.

| Situazione | Codice | Cosa si può fare |
| --- | --- | --- |
| ospite | `ACCOUNT_REQUIRED`, come per ogni import | accedere |
| nessuna chiave, chiave da riscrivere | `AI_KEY_REQUIRED` | salvarla |
| chiave rifiutata dal fornitore | `AI_KEY_REFUSED` | sostituirla |
| server senza `AI_KEYS_SECRET` | `AI_UNAVAILABLE` | niente, per ora: lo si dice e basta |

- **Un link solo**: la richiesta è rifiutata (403, o 503 se manca il segreto) e il link resta nel
  campo. **Più link**: quelli di TikTok hanno il motivo nella loro riga, gli altri vanno avanti;
  dopo aver salvato la chiave basta «Riprova».
- **Il job controlla di nuovo** prima di aprire il link: la chiave può essere stata tolta mentre
  l'elemento era in coda.
- **Ricetta già nel catalogo pubblico**: si apre senza chiave. Un link corto (`vm.tiktok.com`) non
  dice quale video è senza aprirlo, quindi senza chiave si ferma prima.
- Bozze e ricette da TikTok che esistono già si leggono, si correggono e si pubblicano come prima.
- **«Aggiungi il video»** fa parte della modalità TikTok: stessa regola per i caricamenti nuovi. Una
  trascrizione già fatta si può ancora confermare.
- `sendToAIAllowed` diventa `true` per `tiktok` e, dallo stesso giorno, per `web` (§5.1). GialloZafferano resta `false`, sempre.

## 5. Quando l'AI lavora, e quando non ce la fa

L'AI serve solo se la lettura a regole non basta (meno di 2 ingredienti, o didascalia non in
italiano, `captionNeedsAI`): una didascalia già chiara non costa niente a nessuno.

**Modello**: `claude-haiku-5-5`, costante in un posto solo. È il più economico tra quelli attuali
(0,10 $ e 0,50 $ per milione di token in ingresso e in uscita, contro 4 $ e 20 $ di
`claude-opus-5-5`, usato finora) e il fornitore lo indica per estrarre e classificare testo. Paga
la persona, e il lavoro è mettere in fila al massimo 4.000 caratteri. La qualità su didascalie vere
**non è stata misurata**: nessun test chiama il servizio vero.

Un errore non ferma mai l'import: resta la bozza a regole, e la revisione dice cosa è successo.

| Motivo | Da cosa si riconosce | Cosa si dice di fare |
| --- | --- | --- |
| `key_refused` | 401, o 403 con `permission_error` (lo dice il fornitore, non un proxy in mezzo) | sostituire la chiave; in Impostazioni risulta rifiutata |
| `no_credit` | 402, «credit balance», limite di spesa raggiunto (429) | ricaricare dal fornitore |
| `rate_limited` | altri 429 | riprovare tra qualche minuto |
| `unreachable` | tempo scaduto, rete, 5xx, 529, altri 403 | riprovare più tardi |
| `declined` | `stop_reason: refusal` | completare a mano |
| `invalid` | risposta tagliata o fuori schema, altri 4xx | completare a mano |

- La chiave si segna rifiutata solo se è ancora quella usata: se nel frattempo è stata sostituita,
  quella nuova non si tocca.
- Nei log va solo il motivo, mai l'errore del fornitore.
- Un fornitore non deve lanciare errori: se succede lo stesso, vale come `unreachable` e resta la bozza
  delle regole.
- **Controllo dei numeri** (`import.md` §5.3), adesso che l'AI si accende: un numero scritto dall'AI
  deve essere nella didascalia, in cifre o a parole (italiano, inglese, romeno). Se non c'è, la riga
  resta senza quantità e la revisione dice «Questa dose non è nel testo: controllala»; persone e
  tempi si tolgono, e la revisione dice anche questo. Le somme contano («un litro e mezzo» è 1,5,
  «un paio» è 2) e le ore valgono solo se sono dette come ore: «mezz'ora» è 30 minuti, «1,5 ore»
  sono 90, «2 ore e ½» 150, «3 uova» non sono 180. Le ore scritte in cifre si leggono così:
  - due cifre fino a 59 dopo punto, virgola o due punti sono minuti: «1.30 h», «1,30 ore» e «1:30 h»
    sono 90. Con «,25» e «,50» (o il punto) valgono tutte e due le letture («1.25 hours» è 75 o 85), e
    così dopo i due punti se non sono 00, 15, 30 o 45 («giorno 1:12 ore» sono anche 12 ore);
  - una cifra sola è un decimale: «1.3 ore» sono 78 minuti, come «1,5 ore» sono 90. Se l'AI scrive 90
    per «1.3 ore», il tempo si toglie e lo decide la persona;
  - una virgola senza spazio e una cifra sola possono essere un elenco o un decimale («uova 3,1 ora» è
    un'ora, «per 1,2 ore» sono 72 minuti): valgono tutte e due le letture, tranne «,5» e dopo uno
    zero, che sono decimali («1,5 ore», «0,3 h»). Resta ambiguo «uova 3,5 ore»: si legge tre ore e mezza.
- **La chiave si rilegge subito prima di usarla**: tolta mentre TikTok rispondeva, non si usa più e
  il link si ferma come senza chiave.
- **Una risposta si paga una volta sola.** Subito prima di chiamare l'AI il lavoro in coda si segna
  `aiAsked` (solo quello: né chiave né testo), e solo il tentativo che ha in mano il lavoro può
  farlo. Da lì in poi nessun altro tentativo la chiama di nuovo:
  - se la bozza non si salva, si riprova sul posto con la risposta già in memoria (fino a tre volte
    se due transazioni si sono incrociate, poi un altro giro dopo mezzo secondo);
  - se non va lo stesso, o se il server si ferma mentre l'AI risponde, il link finisce non riuscito,
    senza «Riprova», e il messaggio dice com'è andata: l'AI è già stata interrogata, non l'abbiamo
    chiesto di nuovo, per riprovare si incolla di nuovo il link. La risposta persa resta pagata.
- **I testi si puliscono prima dell'AI**: il carattere zero e le mezze emoji (anche quelle che
  verrebbero dai nostri tagli) non si possono salvare, quindi si tolgono da quello che dice TikTok, e
  di nuovo da tutta la bozza prima di scriverla.
- **Il tempo**: tutte le richieste a TikTok insieme hanno 25 secondi e l'AI 30, così finiscono prima
  dei 60 del turno del lavoro in coda. Segnare `aiAsked` fa ripartire quei 60 secondi: anche se il
  resto è stato lento, nessun altro prende il lavoro mentre l'AI risponde. Allo spegnimento il server aspetta il lavoro in corso, quindi
  fino a circa 55 secondi: quanto gliene lascia chi lo ferma (`stop_grace_period`) si decide nella
  configurazione della macchina, non in questo repo. Se sono meno, vale la regola qui sopra: non si
  paga due volte, ma quel link va incollato di nuovo.
- «Importa di nuovo il video» crea un'altra bozza: la nota dice di scartare quella vecchia.

### 5.1 Le pagine di «Altri siti»

Dal 22/12/2026 la stessa chiave serve anche a una pagina senza ricetta strutturata (`import.md` §3.2).
Modello, motivi di errore, controllo dei numeri e «si paga una volta» sono gli stessi. Cambia questo:

- **La chiave non è obbligatoria**: se manca, è stata rifiutata o non si legge più, resta solo titolo e
  immagine, senza messaggi in più. Si cerca subito prima di chiedere.
- **Il testo è più lungo**: fino a 12.000 caratteri invece di 4.000.
- **Se l'AI non ce la fa** non c'è una bozza a regole: restano titolo e immagine, e il messaggio dice perché.
- **Il tempo**: la pagina ha 15 secondi e il suo thread 10; poi `aiAsked` fa ripartire i 60 del turno, e
  l'AI ne ha 30.

## 6. Fuori da questo passo

- **La trascrizione all'AI** (`import.md` §7.3). La trascrizione arriva dopo la bozza, si corregge a
  mano e si unisce dentro una transazione che non può aspettare un modello: servono un job e uno
  stato in più nella revisione. Per ora la leggono le regole, come oggi.
- Altri fornitori, un tetto di spesa nel sito, il conto dei token usati.
- La rotazione di `AI_KEYS_SECRET` senza riscrivere le chiavi: `key_version` la rende possibile.
