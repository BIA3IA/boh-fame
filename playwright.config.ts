import { defineConfig, devices } from "@playwright/test";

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
const baseURL = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "tests/e2e",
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
          command: "node apps/api/dist/server.js",
          url: `${baseURL}/health`,
          reuseExistingServer: false,
          env: {
            PORT: String(port),
            APP_ORIGIN: baseURL,
            WEB_DIST_DIR: "apps/web/dist",
            DEMO_MODE: "true",
            LOG_LEVEL: "warn",
            DATABASE_URL: process.env.DATABASE_URL ?? "",
            // Import fetches go to the local fixture site, never to the internet.
            IMPORT_TEST_UPSTREAM: `http://127.0.0.1:${fixturePort}`,
            // So do OpenStreetMap requests (nearby stores): synthetic shops and places only.
            PLACES_TEST_UPSTREAM: `http://127.0.0.1:${fixturePort}`,
            // "Accedi con PocketID" goes to the local fake provider (test values, not secrets;
            // http is accepted because NODE_ENV is not production).
            OIDC_ISSUER: `http://127.0.0.1:${oidcPort}`,
            OIDC_CLIENT_ID: oidc.clientId,
            OIDC_CLIENT_SECRET: oidc.secret,
          },
        },
      ],
});
