# Deploy

## Produzione: Drago Nero (`bohfame.bia3ia.com`)

Il sito vero gira su Drago Nero, la macchina Oracle di Bianca, definita in `BIA3IA/dragonero` (ruolo `apps`,
`docs/technical-spec.md` §6.5 di quel repo). Qui non c'è niente da lanciare a mano:

- **Ogni push su `main`** fa partire `.github/workflows/deploy.yml`, tranne quando cambiano solo documenti o test
  (`paths-ignore` nel workflow): l'app sarebbe la stessa e ogni deploy consuma circa 4 minuti di Actions. Si può
  sempre lanciare a mano da Actions (`workflow_dispatch`): serve anche dopo un deploy fallito, perché un push
  successivo di soli documenti o test non lo ritenta. Il workflow costruisce l'immagine `linux/arm64` (lo
  stage di build gira nativo sul runner amd64, vedi il `Dockerfile`), la comprime e la manda via SSH all'utente
  `bohfame` della macchina.
- La chiave SSH può eseguire solo `dragonero-app bohfame deploy`. Il comando carica l'immagine, accetta solo
  `boh-fame:<commit>`, la avvia e aspetta che `app` e `db` siano sani. Se non lo diventano entro 5 minuti
  rimette la versione precedente e il workflow fallisce.
- Lo stack della macchina è quello di `compose.prod.yml` **senza Caddy e senza il servizio `backup`**: l'HTTPS
  lo fa nginx, che inoltra a `127.0.0.1:3100`, e il `pg_dump` notturno (01:30) lo fa la macchina, prima del
  backup restic fuori sede. Il compose e le impostazioni sono nel repo della macchina, non qui.
- Le impostazioni non segrete (`DEMO_MODE`, `AUTH_ALLOWED_EMAILS`, `OIDC_ISSUER`, `OIDC_CLIENT_ID`,
  `OIDC_NAME`, …) sono in `group_vars/all/sites.yml` di dragonero. La password del database la genera la
  macchina. `OIDC_CLIENT_SECRET` sta nei segreti sops di dragonero (`dragonero_app_secrets.bohfame`), dove prima
  c'erano `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET`, che l'app non legge più e si possono togliere.
- **Accesso con PocketID**: l'istanza è `https://auth.tommasomorganti.com`, ospitata fuori da Drago Nero (sulla
  macchina non gira niente di PocketID). Finché `OIDC_ISSUER`,
  `OIDC_CLIENT_ID` e `OIDC_CLIENT_SECRET` non ci sono tutte e tre, il sito funziona solo con gli ospiti. Il
  container `app` deve poter raggiungere l'indirizzo dell'issuer (discovery, token e chiavi passano dal server,
  non dal browser). Come creare il client in PocketID: sotto, «Accesso con PocketID».
- Segreti di questo repo, per il workflow: `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS`, `DEPLOY_HOST`,
  `DEPLOY_USER` (`bohfame`).
- Una migrazione che la versione precedente non sa gestire rende inutile il ritorno indietro automatico: in quel
  caso si corregge in avanti con un nuovo commit.
- **Limite minimo di ritorno per il calendario, passo 4a («Pasto da decidere»)**: almeno la release del passo
  **4a0** (compatibilità di ritorno: legge `undecided` in sola lettura, rifiuta con `409 MEAL_UNDECIDED` le
  mutazioni che non sanno preservare le opzioni, e legge senza errori le nuove righe di sistema nei commenti;
  `docs/algoritmi/calendario-proposte.md` §A.1, §A.9). Il passo 4a non va distribuito prima che 4a0 sia in
  produzione.
- **Limite minimo di ritorno per il calendario, passo 4b («Mi va» e la scadenza)**: almeno la release del passo
  **4a** (`8412c31`). Decide, annulla, sposta e cancella i pasti con voti e scadenza senza perderli; nel
  frattempo niente si chiude da solo. Un limite: un'opzione votata da altri e ritirata mentre gira 4a sparisce
  dopo 24 ore, invece di restare tra le scartate. Se una scadenza passa mentre gira 4a, al ritorno di 4b il voto
  si chiude con i soli voti dati prima: con 4a non si vota, e chi propone o sceglie lì non lascia un «Mi va».
- **Limite minimo di ritorno per il calendario, passo 4c (la ruota del pasto)**: almeno la release del passo **4b**
  (`1be0935`). Legge, annulla, sposta e cancella i pasti decisi dalla ruota, e i giri restano nel database. Nel
  frattempo una parità alla scadenza non si scioglie da sola: il pasto resta «Decidiamo a mano», anche quando torna 4c.
- **Limite di ritorno per le unioni del catalogo, passo 9b**: a una versione **prima** del 9b, con unioni già
  fatte («Unioni fatte» in `/operatore/catalogo`), si torna solo con `SEED_ON_START=false`. Quel seed non
  conosce le unioni: rimette all'alimento rimasto i soli allergeni del file e toglie quelli presi
  dall'alimento unito, così una ricetta può risultare «compatibile» a una persona allergica. Senza seed gli
  allergeni restano quelli del database, e la versione vecchia segue già i rimandi. Su Drago Nero la
  variabile è in `group_vars/all/sites.yml` di dragonero (oggi `"true"`) e va cambiata **prima** di far
  partire la versione vecchia; su un VPS è in `.env`. Tornando avanti si rimette `true`: il seed del 9b
  riscrive le unioni, anche se quello vecchio è già passato. Il ritorno automatico di un deploy fallito usa la
  configurazione com'è: non è un rischio al primo deploy del 9b (nessuna unione ancora) né dopo, quando
  la versione precedente è già il 9b o una successiva.
- **La voce dei video TikTok** (sotto, «La voce dei video») è spenta. Per accenderla, alla macchina servono il
  servizio `transcriber` nel suo compose (la stessa immagine `boh-fame:<commit>`, comando `transcriber`, una rete
  interna con `app`), il segreto `TRANSCRIBER_TOKEN` per tutti e due e, in nginx, un limite di 100 MB **solo** su
  `POST /api/v1/recipe-drafts/<id>/video` (il resto del sito resta a 10 MB). Il comando di deploy non cambia:
  l'immagine è una sola. Prima si rifà la prova di whisper.cpp sulla macchina, mentre i siti lavorano
  (`docs/algoritmi/import.md` §8.3).
- **L'import da TikTok** vuole il segreto `AI_KEYS_SECRET` (`openssl rand -hex 32`), che cifra le chiavi AI che
  ognuno salva nelle Impostazioni (`docs/algoritmi/chiavi-ai.md`): nei segreti sops di dragonero, accanto a
  `OIDC_CLIENT_SECRET`. Si può pubblicare prima che ci sia: senza, i link TikTok rispondono «non disponibile per
  ora» e il resto funziona. Va conservato: se cambia o si perde, ognuno deve riscrivere la sua chiave. Il
  container `app` deve poter uscire in https verso `api.anthropic.com`. `ANTHROPIC_API_KEY` non serve più.
- **Il caricamento di negozi e prezzi** (`docs/ingest.md`) esiste solo con il segreto `INGEST_TOKEN`
  (`openssl rand -hex 32`) nei segreti sops di dragonero, accanto a `OIDC_CLIENT_SECRET`. Senza, gli
  indirizzi `/api/v1/ingest/*` rispondono `404`. La fonte è accesa e quello che si carica si vede
  subito. Per nasconderla: `docker compose exec app node dist/ops.js provider-status ingest evaluating`.
- **Una voce personale per i passi** (`docs/algoritmi/voce-cucina.md`) esiste solo con il segreto `VOICE_TOKEN`
  (`openssl rand -hex 32`), diverso da `INGEST_TOKEN`: se sono uguali l'app non parte. Va messo accanto agli altri segreti e
  dato solo a chi genera l'audio. Senza, `/api/v1/voice/*` risponde `404` e legge il dispositivo. L'audio sta nel database:
  nessun volume nuovo, backup più grandi al massimo di 300 MB. Per spegnere e cancellare tutto: prima si toglie il segreto e si
  riavvia, poi `node dist/ops.js voice-delete-all --yes`.

Il resto di questa pagina vale per un VPS qualsiasi, con `compose.prod.yml` e Caddy.

## Deploy su un VPS con Docker

Lo stack di produzione è in `compose.prod.yml` e ha quattro servizi:

- **db**: PostgreSQL 18, con i dati nel volume `pgdata`.
- **app**: l'immagine del `Dockerfile`. L'API serve anche il sito già compilato sulla stessa origine. A ogni avvio applica le migrazioni e poi il seed di produzione (`node dist/seed.js`, saltato con `SEED_ON_START=false`), che è idempotente: riallinea registro delle fonti, tag, ingredienti e abbinamenti dei prezzi, e cancella le 18 ricette di prova della fonte `boh-fame` se ci sono (decisione del 18/12/2026, `docs/decisions.md`). Le ricette di prova esistono solo in sviluppo e nei test (`pnpm db:seed`, che passa `--sample-recipes`).
- **caddy**: HTTPS automatico (Let's Encrypt) e reverse proxy verso `app`.
- **backup**: un `pg_dump` ogni notte nella cartella `./backups`.
- **transcriber** (solo con il profilo `voce`): la stessa immagine avviata con il comando `transcriber`, per la
  voce dei video TikTok. Sotto, «La voce dei video».

### Cosa serve

- Un VPS Linux con Docker Engine e il plugin Compose (`docker compose version`). Basta 1 GB di RAM; per la build dell'immagine sono meglio 2 GB, oppure costruiscila altrove (vedi sotto).
- Un dominio o sottodominio con un record DNS A/AAAA che punta al VPS.
- Le porte 80 e 443 aperte verso il VPS (servono a Caddy per il certificato).

### Primo avvio

```sh
git clone git@github.com:BIA3IA/boh-fame.git && cd boh-fame
cp deploy/env.prod.example .env
# modifica .env: BOHFAME_DOMAIN e POSTGRES_PASSWORD (openssl rand -hex 32)
docker compose -f compose.prod.yml up -d --build
docker compose -f compose.prod.yml logs -f app   # attendi "listening"
```

Apri `https://<BOHFAME_DOMAIN>`: il certificato arriva al primo accesso, di solito in pochi secondi.

Note sul file `.env`:

- Non va mai messo nel repository: `.gitignore` lo esclude già.
- `DEMO_MODE=true` mostra negozi e prezzi inventati, con il banner "Modalità demo". Serve per far provare il sito; lascialo `false` quando usi prezzi veri.
- **Negozi vicini** non chiede niente: è acceso di default. Il container `app` deve poter uscire in https verso
  `overpass.private.coffee`, `ovp.dresel.systems` e `nominatim.openstreetmap.org`. `OSM_PLACES_ENABLED=false` lo
  spegne (per esempio se un servizio chiede di smettere); `OSM_OVERPASS_URLS` e `OSM_NOMINATIM_URL` cambiano i
  servizi usati. Regole d'uso e limiti in `docs/sources.md` («openstreetmap»).
- Per importare da TikTok serve `AI_KEYS_SECRET` (`openssl rand -hex 32`): cifra le chiavi AI personali. Vuoto, i
  link TikTok non sono disponibili. Non cambiarlo: le chiavi salvate non si leggerebbero più.
- Per l'accesso con PocketID compila `OIDC_ISSUER`, `OIDC_CLIENT_ID` e `OIDC_CLIENT_SECRET` (vedi «Accesso con PocketID» qui sotto).

### Accesso con PocketID

L'unico modo di accedere è PocketID, un provider OpenID Connect self-hosted con sole passkey
(`docs/decisions.md`, «Accesso con PocketID»; guida passo passo nel README).

| Variabile | Valore |
| --- | --- |
| `OIDC_ISSUER` | L'`APP_URL` di PocketID, esatto e senza `/` finale: `https://auth.tommasomorganti.com`. Deve essere `https://` in produzione e coincidere con il campo `issuer` di `<issuer>/.well-known/openid-configuration`, altrimenti ogni accesso finisce in «errore» e il log dice `issuer mismatch`. |
| `OIDC_CLIENT_ID` | Il **Client ID** del client in PocketID. |
| `OIDC_CLIENT_SECRET` | Il **Client secret** (si vede una volta sola). Segreto: mai nel repo, mai in `VITE_*`. |
| `OIDC_NAME` | Facoltativa: il nome sul pulsante «Accedi con …». Default `PocketID`. |
| `AUTH_ALLOWED_EMAILS` | Facoltativa: solo questi indirizzi, verificati in PocketID, possono entrare. Non basta da sola (README, «Chi entra»): il controllo vero sono i gruppi del client. |

Tutte e tre le prime o nessuna (senza: solo ospiti). Le vecchie `GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET` e `GOOGLE_OIDC_TEST_ISSUER` non servono più e vengono ignorate.

In PocketID: **Administration → OIDC Clients → Add OIDC Client**, client confidenziale, con
**Callback URL** `https://<BOHFAME_DOMAIN>/api/v1/auth/oidc/callback`. Il percorso dice `oidc`,
non il nome del provider: era `/api/v1/auth/google/callback` e cambia con questa versione. Poi
nella scheda **Access** scegli i gruppi ammessi: senza, non entra nessuno. Non **All Users**:
l'istanza è condivisa e farebbe entrare tutti i suoi utenti. Lascia la firma dei token al default
(RS256) o a uno degli algoritmi elencati nel README.
PKCE si può accendere (lo usiamo sempre). Gli ambiti richiesti sono solo `openid email`.

Il primo accesso dopo l'avvio legge il documento di discovery (timeout 10 s) e lo tiene in memoria
fino al riavvio; se PocketID non risponde l'accesso dà «errore» e il successivo riprova, senza
riavviare l'app. Le chiavi di firma si ricaricano da sole quando PocketID le ruota.

### Aggiornare

```sh
git pull
docker compose -f compose.prod.yml up -d --build
```

Le migrazioni partono da sole all'avvio del container `app`. Se una migrazione fallisce, il container non parte e la versione precedente non è più in esecuzione. In quel caso torna al commit precedente (`git checkout <commit>`), rifai `up -d --build` e controlla i log.

Se il VPS ha poca memoria, costruisci l'immagine sul tuo computer e copiala sul VPS:

```sh
docker build -t boh-fame:latest .
docker save boh-fame:latest | ssh vps docker load
ssh vps 'cd boh-fame && docker compose -f compose.prod.yml up -d --no-build'
```

### La voce dei video

«La ricetta è detta nel video?» nelle bozze TikTok (`docs/algoritmi/import.md` §7). È spenta di default; spenta,
il servizio non parte e la pagina non ne mostra niente.

- **Il servizio `transcriber`** è l'immagine dell'app avviata con il comando `transcriber`. Riceve il video
  dall'app, ne tiene solo l'audio (ffmpeg, 16 kHz mono, al massimo 3 minuti) e cancella subito il video; poi un
  job dell'app gli chiede di ascoltarlo (whisper.cpp, modello `small` dentro l'immagine, 1 thread, una
  trascrizione alla volta, al massimo 20 minuti) e l'audio si cancella. Un audio in attesa da più di 2 ore si
  cancella da solo; ne aspettano al massimo 10. Non ha database né internet: la sua sola rete è quella interna
  con `app`, e ogni richiesta porta il segreto condiviso.
- **Accenderla**, in `.env`: `TRANSCRIBE_ENABLED=true`, `COMPOSE_PROFILES=voce` (fa partire `transcriber`) e
  `TRANSCRIBER_TOKEN` (`openssl rand -hex 32`, un segreto: lo leggono tutti e due). Poi
  `docker compose -f compose.prod.yml up -d`. Spegnerla: `TRANSCRIBE_ENABLED=false` e di nuovo `up -d`; i job
  rimasti in coda non partono, gli audio si cancellano entro 2 ore.
- **Limiti** (`compose.prod.yml`): 1 CPU con peso basso (`cpu_shares: 256`), 1,5 GB di memoria (ne usa circa
  0,8 mentre ascolta), file system in sola lettura tranne il volume `transcriber_work`, nessun privilegio.
- **Il proxy** deve lasciar passare 100 MB sulla sola rotta `POST /api/v1/recipe-drafts/<id>/video`, senza
  tenere tutto il corpo in memoria e con un'attesa lunga (fino a 15 minuti) per i telefoni lenti. Il `Caddyfile`
  lo fa già (10 MB per il resto del sito). Con nginx:

  ```nginx
  location ~ ^/api/v1/recipe-drafts/[0-9a-fA-F-]{36}/video$ {
      client_max_body_size 101m;
      proxy_request_buffering off;
      proxy_read_timeout 900s;
      proxy_send_timeout 900s;
      proxy_pass http://127.0.0.1:3100;
  }
  ```

- **Log**: `docker compose -f compose.prod.yml logs -f transcriber`. Solo id, byte e durate, mai il testo.

### Backup e ripristino

- Il servizio `backup` crea ogni notte `backups/bohfame-AAAAMMGG-HHMMSS.dump`, all'ora `BACKUP_HOUR` (UTC).
- I file più vecchi di `BACKUP_KEEP_DAYS` giorni vengono cancellati.
- Copia periodicamente la cartella `backups/` fuori dal VPS, ad esempio con `rsync` sul tuo computer: un backup che sta solo sul VPS si perde insieme al VPS.

Backup manuale:

```sh
docker compose -f compose.prod.yml exec backup sh /usr/local/bin/backup.sh
```

Ripristino (sovrascrive il database corrente):

```sh
docker compose -f compose.prod.yml stop app
docker compose -f compose.prod.yml exec -T db \
  pg_restore -U bohfame -d bohfame --clean --if-exists --no-owner < backups/bohfame-<data>.dump
docker compose -f compose.prod.yml start app
```

Per provare un backup senza toccare i dati veri, ripristinalo in un database di prova:

```sh
docker compose -f compose.prod.yml exec db createdb -U bohfame prova
docker compose -f compose.prod.yml exec -T db pg_restore -U bohfame -d prova --no-owner < backups/<file>.dump
docker compose -f compose.prod.yml exec db dropdb -U bohfame prova
```

### Operatività

- **Log:** `docker compose -f compose.prod.yml logs -f app` mostra JSON su una riga, senza cookie né dati personali.
- **Stato:** `docker compose -f compose.prod.yml ps` mostra anche l'healthcheck di `app`, che interroga `/health` (il processo risponde, senza toccare database né fonti esterne). Per sapere se il database risponde: `curl -s https://<BOHFAME_DOMAIN>/health/ready` (`503` con `"database": "unavailable"` se non risponde entro 2 secondi).
- **Log:** `docker compose -f compose.prod.yml logs -f app`. Ogni servizio tiene al massimo 5 file da 10 MB (driver `local`, in `compose.prod.yml`), senza contenuti privati.
- **Job in background:** importazioni, aggiornamento prezzi, pulizia giornaliera e rilettura delle righe girano nel processo `app`. Ogni job scrive una riga `"msg":"job"` con tipo, tentativo, esito e durata; la pulizia scrive `"msg":"retention"` con i conteggi.
- **Rilettura delle righe delle ricette (dalle 04:30, ora di Roma; `docs/algoritmi/alimenti.md` §6.8):** rilegge la revisione attuale di ogni ricetta con il catalogo di oggi. Una riga non riconosciuta che ora ha un solo alimento sicuro lo prende; una riga riconosciuta in automatico che ora andrebbe altrove non cambia, diventa «da rivedere» per chi possiede la ricetta; una riga confermata da una persona non si tocca; una riga salvata senza quantità perché il lettore non la capiva («cipolle 1») la riprende dal suo testo, se nessuno l'ha cambiata. `CATALOG_RELINK=count` (il default) è il giro di prova: scrive solo `"msg":"relink"` con i conteggi (`linked`, `marked`, `cleared`, `reread`, `unchanged`, `confirmed`), senza cambiare niente. Quando i numeri convincono, `CATALOG_RELINK=apply`; `off` lo spegne. Ogni giro che scrive lascia in `audit_events` (`catalog.relink`) le righe cambiate, per poterle rimettere a mano. A mano: `node dist/ops.js relink` conta, `node dist/ops.js relink --apply` scrive. Lo stesso giro, con lo stesso interruttore, rilegge i prodotti caricati (`docs/algoritmi/prodotti.md` §5): scrive `"msg":"relink_products"` con i conteggi (`products`, `linked`, `moved`, `unlinked`, `unchanged`, `doubtful`) e lascia gli abbinamenti cambiati in `audit_events` (`catalog.relink_products`).
- **Pulizia giornaliera (dalle 03:30, ora di Roma):** cancella gli ospiti inattivi da `SESSION_IDLE_DAYS` giorni e gli account inattivi da `ACCOUNT_IDLE_DAYS` giorni (con tutti i loro dati), le sessioni scadute, i job finiti da più di 7 giorni, le bozze d'importazione chiuse da 7 giorni o mai riviste da 30, i lotti d'importazione vecchi di 30 giorni, i preventivi di oltre 30 giorni a cui non punta nient'altro e l'audio dei passi che nessuna ricetta usa da 30 giorni o di una voce sostituita in tutti i passi che lo usano. `RETENTION_ENABLED=false` la spegne. I backup notturni conservano i dati cancellati fino a `BACKUP_KEEP_DAYS` giorni: dopo un ripristino lancia subito `node dist/ops.js retention`.
- **Limiti contro gli abusi:** chi supera un limite riceve `429` con `Retry-After` (valori in `docs/decisions.md`, «M6»). Il conteggio è per sessione; senza sessione vale l'indirizzo del client, letto da `X-Forwarded-For` solo perché `compose.prod.yml` imposta `TRUST_PROXY=true` e Caddy riscrive quell'intestazione. Non esporre la porta 3000 di `app` direttamente: con `TRUST_PROXY=true` chiunque potrebbe inventarsi l'indirizzo.
- **Comandi operatore** (spec §22.6), dentro il container:

  ```sh
  docker compose -f compose.prod.yml exec app node dist/ops.js providers                          # stato delle fonti prezzi
  docker compose -f compose.prod.yml exec app node dist/ops.js provider-status open-prices disabled # interruttore d'emergenza
  docker compose -f compose.prod.yml exec app node dist/ops.js refresh open-prices                 # aggiornamento subito (se permesso)
  docker compose -f compose.prod.yml exec app node dist/ops.js coverage open-prices                # negozi, prodotti con prezzo, data più recente
  docker compose -f compose.prod.yml exec app node dist/ops.js coverage --unpriced                 # perché mancano i prezzi: ricette pubbliche contro il listino di ogni catena
  docker compose -f compose.prod.yml exec app node dist/ops.js failed-jobs                         # ultimi job falliti
  docker compose -f compose.prod.yml exec app node dist/ops.js voice-status                        # audio dei passi: versioni, file, peso, tetto di oggi
  docker compose -f compose.prod.yml exec app node dist/ops.js voice-delete-all --yes              # cancella tutto l'audio dei passi (prima togli VOICE_TOKEN)
  docker compose -f compose.prod.yml exec app node dist/ops.js retry-job <id>                      # rimette in coda un job fallito
  docker compose -f compose.prod.yml exec app node dist/ops.js relink                              # righe delle ricette e prodotti caricati: conta cosa cambierebbe
  docker compose -f compose.prod.yml exec app node dist/ops.js relink --apply                      # e lo scrive
  docker compose -f compose.prod.yml exec app node dist/ops.js retention                           # pulizia subito, con i conteggi
  ```

- **Prezzi automatici (Esselunga):** il rilascio porta già due interruttori su tre (registro e migrazione 0041). Manca `PROVIDER_REFRESH_ENABLED=true`: su un VPS in `.env`, poi `docker compose -f compose.prod.yml up -d`; su Drago Nero in `group_vars/all/sites.yml` di dragonero, che la applica alle 04:00 o con `sudo dragonero-apply`. Al riavvio, dopo le 06:00, legge subito; poi ogni giorno tra le 05:00 e le 06:00. Per controllare: `ops.js providers` (`esselunga`, `enabled`, `attivo`) e `ops.js coverage esselunga`. Per spegnerla subito: `ops.js provider-status esselunga disabled`, che nasconde anche i prezzi già letti. Se il sito rifiuta (`401`/`403`), passa a `degraded` e si ferma: non si riprova in un altro modo. Se il giro del giorno è fallito per un errore passeggero, `ops.js refresh esselunga` non basta: `ops.js failed-jobs`, poi `ops.js retry-job <id>`.
- **Prezzi automatici (Open Prices):** spenti. Si accendono solo quando la fonte supera il gate di `docs/sources.md` (sezione «open-prices»), e servono tre interruttori: `PROVIDER_REFRESH_ENABLED=true` in `.env`, `refresh.enabled: true` nel registro (`packages/db/src/seed/registry.ts`, con le evidenze) e lo stato `enabled` (`ops.js provider-status open-prices enabled`). Per fermarli subito basta il terzo, senza nuovo rilascio: anche i job già in coda si fermano. Un `401`/`403` o una risposta che non capiamo mette la fonte in stato `degraded` da sola.
- **Prodotti dal codice a barre (Open Food Facts):** servono due interruttori. Il rilascio porta il primo: lo stato `enabled` (registro e migrazione 0052, che accende la fonte solo se era ancora `evaluating`). Il secondo è `OFF_LOOKUP_ENABLED=true`: su un VPS in `.env`, poi `docker compose -f compose.prod.yml up -d`; su Drago Nero in `group_vars/all/sites.yml` di dragonero, che la applica alle 04:00 o con `sudo dragonero-apply`. L'ordine non conta: finché ne manca uno il sito non chiede niente. Per controllare: `ops.js providers` (`open-food-facts`, `enabled`); dice solo del primo interruttore: che funzioni si vede dalla data dell'ultimo successo, dopo il primo codice cercato (la colonna dell'aggiornamento dice sempre «fermo»: qui non c'è niente da aggiornare). Per spegnerli subito: `ops.js provider-status open-food-facts disabled` (gli allergeni già letti continuano a valere per gli avvisi). Le richieste si fermano da sole per 10 minuti se loro rispondono `429` o `503` o se due di fila falliscono; con `401`/`403` la fonte passa a `degraded` e riparte solo a mano. Il resto dei codici a barre funziona anche con la fonte spenta, con i dati nostri. **Nessuno l'ha provata su prodotti veri** (`docs/sources.md`, sezione «open-food-facts»): chi vuole farlo la spegne (`ops.js provider-status open-food-facts disabled`: a fonte accesa il comando si rifiuta, perché insieme al sito supererebbe il loro limite), usa `docker compose exec app node dist/ops.js off-trial <codici>`, circa 20 codici di prodotti che ha davanti, separati da uno spazio (al massimo 30, circa 7 secondi a codice; un comando alla volta). Dice nome, quantità e alimento proposto di ognuno, e alla fine i totali; non salva niente. Poi la riaccende (`… enabled`).
- **Spegnere tutto:** `docker compose -f compose.prod.yml down`. I volumi restano; con `-v` si cancellano anche i dati.
