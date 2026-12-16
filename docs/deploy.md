# Deploy su un VPS con Docker

Lo stack di produzione è in `compose.prod.yml` e ha quattro servizi:

- **db**: PostgreSQL 18, con i dati nel volume `pgdata`.
- **app**: l'immagine del `Dockerfile`. L'API serve anche il sito già compilato sulla stessa origine. A ogni avvio applica le migrazioni e riallinea il seed del catalogo, che è idempotente.
- **caddy**: HTTPS automatico (Let's Encrypt) e reverse proxy verso `app`.
- **backup**: un `pg_dump` ogni notte nella cartella `./backups`.

## Cosa serve

- Un VPS Linux con Docker Engine e il plugin Compose (`docker compose version`). Basta 1 GB di RAM; per la build dell'immagine sono meglio 2 GB, oppure costruiscila altrove (vedi sotto).
- Un dominio o sottodominio con un record DNS A/AAAA che punta al VPS.
- Le porte 80 e 443 aperte verso il VPS (servono a Caddy per il certificato).

## Primo avvio

```sh
git clone git@github.com:BIA3IA/boh-fame.git && cd boh-fame
cp deploy/env.prod.example .env
# modifica .env: BOHFAME_DOMAIN e POSTGRES_PASSWORD (openssl rand -base64 32)
docker compose -f compose.prod.yml up -d --build
docker compose -f compose.prod.yml logs -f app   # attendi "listening"
```

Apri `https://<BOHFAME_DOMAIN>`: il certificato arriva al primo accesso, di solito in pochi secondi.

Note sul file `.env`:

- Non va mai messo nel repository: `.gitignore` lo esclude già.
- `DEMO_MODE=true` mostra negozi e prezzi inventati, con il banner "Modalità demo". Serve per far provare il sito; lascialo `false` quando usi prezzi veri.
- Per l'accesso con Google compila `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET` (guida nel README, «Accesso con Google»). L'URI di reindirizzamento da registrare è `https://<BOHFAME_DOMAIN>/api/v1/auth/google/callback`.

## Aggiornare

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

## Backup e ripristino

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

## Operatività

- **Log:** `docker compose -f compose.prod.yml logs -f app` mostra JSON su una riga, senza cookie né dati personali.
- **Stato:** `docker compose -f compose.prod.yml ps` mostra anche l'healthcheck di `app`, che interroga `/health`.
- **Spegnere tutto:** `docker compose -f compose.prod.yml down`. I volumi restano; con `-v` si cancellano anche i dati.
