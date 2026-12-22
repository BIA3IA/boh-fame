# Boh, fame.

Responsive React site that helps choose what to cook (alone, as a couple or in a group) from
people, time, pantry and budget at a chosen store. Private use by the owner and a few friends.
The product spec is `docs/spec.md` (Italian, authoritative); read the sections for the milestone
you work on before changing the data model or the cost engine. UI copy is Italian.

## Setup

```sh
mise install
pnpm install
docker compose -f compose.dev.yml up -d --wait
eval "$(scripts/dev-env.sh)"     # DATABASE_URL / TEST_DATABASE_URL from the random compose port
pnpm db:migrate && pnpm db:seed  # synthetic data only
```

A throwaway Postgres container (outside compose) is started with `--rm --tmpfs /var/lib/postgresql`
and removed with `docker rm -fv`: otherwise each one leaves an anonymous volume of about 80 MB.

## Checks

```sh
pnpm typecheck
pnpm test        # needs TEST_DATABASE_URL (API integration tests use real Postgres)
pnpm build
E2E_PORT=<free port> pnpm test:e2e
```

Run them before pushing a milestone. `pnpm build` must precede `test:e2e` (it runs the production build).
On Drago Bianco leave `PLAYWRIGHT_BROWSERS_PATH` unset (`env -u PLAYWRIGHT_BROWSERS_PATH …` if the shell
sets it): `/opt/dragobianco/playwright/browsers` lacks this project's Playwright version. If the browser
is missing, `pnpm exec playwright install chromium`.

## Conventions

- Conventional commits: `feat: …`, `fix(scope): …`, `chore: …`.
- Workflow: branches and pull requests; the owner merges. Since 2026-12-18 every push to `main`
  deploys to production (`bohfame.bia3ia.com`, `docs/deploy.md`), except when it only changes
  documents or tests, so committing straight to `main`, as before, would publish unreviewed code.
  Never force-push or rewrite pushed history; keep every commit typechecking and its tests green.
- Layout: `apps/web`, `apps/api`, `packages/{contracts,domain,db}`. `packages/domain` must not
  import React, the ORM, or HTTP clients.
- Contracts first: request/response shapes live in `packages/contracts` (Zod) and are shared.
- Schema changes: edit `packages/db/src/schema.ts`, then `pnpm db:generate --name <topic>` and
  commit the SQL migration. Never hand-edit applied migrations.
- TypeScript is `erasableSyntaxOnly`: no parameter properties, no TS `enum`/`namespace`.
- Money is integer cents, quantities are decimal strings (`decimal.js` in the domain). Unknown
  stays `null`: never turn a missing price, time or quantity into zero.
- Every private query filters by the session principal; a foreign or malformed id answers 404.
- Demo data is labelled `demo` and only exists with `DEMO_MODE=true`.
- Saved imports are public, one per canonical URL; own recipes are private unless the «Privata»
  switch is off. The 18 `boh-fame` sample recipes exist only in dev and tests (`pnpm db:seed`
  passes `--sample-recipes`; the production seed deletes them). Owner's decision of 18/12/2026:
  `docs/decisions.md`, «Ricette pubbliche».
- UI changes follow `docs/design.md` (direction and anti-"AI slop" rules); screenshot phone and
  desktop, dark and light, before committing.
- Record deviations from the spec in `docs/decisions.md`, source decisions in `docs/sources.md`,
  and keep the milestone table in `README.md` true.

## Never

- Use production data or real personal data; seeds and fixtures are synthetic.
- Enable a recipe or price source without recording the evidence in `docs/sources.md`.
  Recipe sites without an entry are covered by `web` (owner's decision of 22/12/2026,
  `docs/sources.md#web`): don't add a check or an approval step. Only exception: `ingest`, turned on by the owner on 22/12/2026 (`docs/decisions.md`, «I prezzi
  caricati si vedono»); don't turn it off on your own.
- Rehost third-party recipe photos (they are only linked from the source).
- Mark automatic price retrieval as done with demo or fake data.
- Put secrets in `VITE_*` variables, commits or logs.
