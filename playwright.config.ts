import { defineConfig, devices } from "@playwright/test";

/**
 * Browser tests run against the production build (API serving the web app on one
 * origin). Start Postgres first and export DATABASE_URL (scripts/dev-env.sh).
 * E2E_PORT lets parallel worktrees avoid each other; E2E_BASE_URL reuses a running server.
 */
const port = Number(process.env.E2E_PORT ?? 4173);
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
    : {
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
        },
      },
});
