#!/usr/bin/env sh
# Print the env vars for local development, pointing at the compose Postgres on its
# random host port. Usage:  eval "$(scripts/dev-env.sh)"
set -eu
cd "$(dirname "$0")/.."
port=$(docker compose -f compose.dev.yml port postgres 5432 | sed 's/.*://')
if [ -z "$port" ]; then
  echo "echo 'Postgres non avviato: docker compose -f compose.dev.yml up -d --wait' >&2; false"
  exit 0
fi
echo "export DATABASE_URL=postgres://dev:dev@127.0.0.1:${port}/bohfame"
echo "export TEST_DATABASE_URL=postgres://dev:dev@127.0.0.1:${port}/bohfame"
echo "export DEMO_MODE=\${DEMO_MODE:-true}"
