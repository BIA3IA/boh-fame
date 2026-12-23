import { defineConfig, devices } from "@playwright/test";
import { INGEST_TOKEN } from "./tests/e2e/ingest-token.ts";
import { VOICE_TOKEN } from "./tests/e2e/voice-token.ts";

/**
 * Browser tests run against the production build (API serving the web app on one
 * origin). Start Postgres first and export DATABASE_URL (scripts/dev-env.sh).
 * E2E_PORT lets parallel worktrees avoid each other; E2E_BASE_URL reuses a running server.
 */
const port = Number(process.env.E2E_PORT ?? 4173);
/** Synthetic recipe site for the import flow (tests/e2e/fixture-server.mjs). */
const fixturePort = Number(process.env.E2E_FIXTURE_PORT ?? port + 1);
/** Fake OpenID provider standing in for PocketID (tests/e2e/fake-oidc.mjs). */
const oidcPort = Number(process.env.E2E_OIDC_PORT ?? port + 2);
const oidc = { clientId: "e2e-client", secret: "e2e-secret" };
/** The transcriber service with fake media tools (tests/e2e/fake-transcriber.mjs). */
const transcriberPort = Number(process.env.E2E_TRANSCRIBER_PORT ?? port + 3);
/** A test value shared by the app and the fake transcriber, not a secret. */
const transcriberToken = "e2e-transcriber-token-0123456789abcdef";
const baseURL = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "tests/e2e",
  globalSetup: "./tests/e2e/setup.ts",
  fullyParallel: true,
  workers: 2,
  reporter: [["list"]],
  use: { baseURL, colorScheme: "dark", trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : [
        {
          command: "node tests/e2e/fixture-server.mjs",
          url: `http://127.0.0.1:${fixturePort}/health`,
          reuseExistingServer: false,
          env: { E2E_FIXTURE_PORT: String(fixturePort) },
        },
        {
          command: "node tests/e2e/fake-oidc.mjs",
          url: `http://127.0.0.1:${oidcPort}/health`,
          reuseExistingServer: false,
          env: { E2E_OIDC_PORT: String(oidcPort), E2E_OIDC_CLIENT_ID: oidc.clientId, E2E_OIDC_CLIENT_SECRET: oidc.secret },
        },
        {
          command: "node tests/e2e/fake-transcriber.mjs",
          url: `http://127.0.0.1:${transcriberPort}/health`,
          reuseExistingServer: false,
          env: { E2E_TRANSCRIBER_PORT: String(transcriberPort), TRANSCRIBER_TOKEN: transcriberToken },
        },
        {
          command: "node apps/api/dist/server.js",
          url: `${baseURL}/health`,
          reuseExistingServer: false,
          env: {
            PORT: String(port),
            APP_ORIGIN: baseURL,
            WEB_DIST_DIR: "apps/web/dist",
            DEMO_MODE: "true",
            LOG_LEVEL: "warn",
            // Every test starts as a new guest from 127.0.0.1: the production 30 an hour runs out.
            GUEST_SESSIONS_PER_HOUR: "1000",
            DATABASE_URL: process.env.DATABASE_URL ?? "",
            // Import fetches go to the local fixture site, never to the internet.
            IMPORT_TEST_UPSTREAM: `http://127.0.0.1:${fixturePort}`,
            // So do OpenStreetMap requests (nearby stores): synthetic shops and places only.
            PLACES_TEST_UPSTREAM: `http://127.0.0.1:${fixturePort}`,
            // Personal AI keys (docs/algoritmi/chiavi-ai.md): a test value, and a fake provider.
            AI_KEYS_SECRET: "e2e-ai-keys-secret-0123456789abcdef",
            AI_TEST_UPSTREAM: `http://127.0.0.1:${fixturePort}`,
            // «Una voce personale» (docs/algoritmi/voce-cucina.md): the test plays the generator.
            VOICE_TOKEN,
            // The price list of a chain (docs/ingest.md): tests/e2e/setup.ts plays the sender.
            INGEST_TOKEN,
            // "Accedi con PocketID" goes to the local fake provider (test values, not secrets;
            // http is accepted because NODE_ENV is not production).
            OIDC_ISSUER: `http://127.0.0.1:${oidcPort}`,
            OIDC_CLIENT_ID: oidc.clientId,
            OIDC_CLIENT_SECRET: oidc.secret,
            // «La ricetta è detta nel video?» (off by default; docs/algoritmi/import.md §7).
            TRANSCRIBE_ENABLED: "true",
            TRANSCRIBER_URL: `http://127.0.0.1:${transcriberPort}`,
            TRANSCRIBER_TOKEN: transcriberToken,
          },
        },
      ],
});
