#!/bin/sh
# Applies migrations, refreshes the idempotent catalog seed, then starts the server.
# Demo stores and prices are seeded only when DEMO_MODE=true.
set -eu
cd /app
node dist/migrate.js
if [ "${SEED_ON_START:-true}" = "true" ]; then
  node dist/seed.js
fi
exec node dist/server.js
