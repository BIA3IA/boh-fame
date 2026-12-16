#!/bin/sh
# One compressed logical backup of the database, then prune old ones.
# Runs inside the `backup` service. By hand:
#   docker compose -f compose.prod.yml exec backup sh /usr/local/bin/backup.sh
set -eu
stamp=$(date +%Y%m%d-%H%M%S)
file="/backups/bohfame-$stamp.dump"
pg_dump --format=custom --no-owner --file="$file.partial"
mv "$file.partial" "$file"
find /backups -name 'bohfame-*.dump' -mtime +"${BACKUP_KEEP_DAYS:-14}" -delete
echo "backup ok: $file"
