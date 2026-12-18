#!/bin/sh
# Applies migrations, refreshes the idempotent seed (source registry, taxonomy, ingredients),
# then starts the server. seed.js without flags is the production seed: it deletes the synthetic
# `boh-fame` recipes, which only development seeds (`pnpm db:seed` passes --sample-recipes).
# Demo stores and prices are seeded only when DEMO_MODE=true.
# With the argument `transcriber` the same image is the transcriber service instead
# (docs/algoritmi/import.md §7.4): no database, no migrations, no seed.
set -eu
cd /app
if [ "${1:-}" = "transcriber" ]; then
  exec node dist/transcriber.js
fi
node dist/migrate.js
if [ "${SEED_ON_START:-true}" = "true" ]; then
  node dist/seed.js
fi
exec node dist/server.js
