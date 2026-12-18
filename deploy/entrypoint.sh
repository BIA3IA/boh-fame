#!/bin/sh
# Applies migrations, refreshes the idempotent seed (source registry, taxonomy, ingredients),
# then starts the server. seed.js without flags is the production seed: it deletes the synthetic
# `boh-fame` recipes, which only development seeds (`pnpm db:seed` passes --sample-recipes).
# Demo stores and prices are seeded only when DEMO_MODE=true.
set -eu
cd /app
node dist/migrate.js
if [ "${SEED_ON_START:-true}" = "true" ]; then
  node dist/seed.js
fi
exec node dist/server.js
