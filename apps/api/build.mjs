// Bundles the API and the workspace packages (TypeScript sources) into one file.
// The API's own npm dependencies stay external (installed in the runtime image); anything
// else the workspace packages use (e.g. decimal.js) is bundled, since pnpm does not hoist it.
import { readFileSync } from "node:fs";
import { build } from "esbuild";

const deps = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).dependencies ?? {};
const external = Object.keys(deps).filter((name) => !name.startsWith("@boh/"));

// server.js, plus the CLIs for the production image (migrate.js, seed.js, ops.js) and transcriber.js:
// they read migrations and seed data from BOHFAME_MIGRATIONS_DIR / BOHFAME_SEED_DATA_DIR.
await build({
  entryPoints: {
    server: new URL("./src/server.ts", import.meta.url).pathname,
    migrate: new URL("../../packages/db/src/cli/migrate.ts", import.meta.url).pathname,
    seed: new URL("../../packages/db/src/cli/seed.ts", import.meta.url).pathname,
    // Operator commands (spec §22.6): docker compose exec app node dist/ops.js <command>
    ops: new URL("./src/cli/ops.ts", import.meta.url).pathname,
    // The thread that reads pages of sites nobody checked (src/import/page-apart.ts), next to server.js.
    "page-worker": new URL("./src/import/page-worker.ts", import.meta.url).pathname,
    // The `transcriber` service (same image, another command: deploy/entrypoint.sh).
    transcriber: new URL("./src/transcriber/main.ts", import.meta.url).pathname,
  },
  outdir: new URL("./dist", import.meta.url).pathname,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node26",
  sourcemap: true,
  external: external.flatMap((n) => [n, `${n}/*`]),
  logLevel: "info",
});
