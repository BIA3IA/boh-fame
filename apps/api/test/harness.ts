import { randomBytes } from "node:crypto";
import { createDb, runMigrations, seedCatalog, seedDemo, seedIngredients, seedRegistry, seedTags } from "@boh/db";
import postgres from "postgres";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";

export const ORIGIN = "http://localhost:5173";

/**
 * Integration tests run against a real PostgreSQL (spec §26.5): each test file
 * gets its own throwaway database inside the compose server, so parallel files
 * and parallel worktrees never share state.
 */
export async function createTestContext(options: { demoMode?: boolean; catalog?: boolean } = {}) {
  const adminUrl = process.env.TEST_DATABASE_URL;
  if (!adminUrl) throw new Error("TEST_DATABASE_URL non impostata: eval \"$(scripts/dev-env.sh)\"");
  const name = `bohfame_test_${randomBytes(6).toString("hex")}`;
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`create database ${name}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const databaseUrl = url.toString();

  await runMigrations(databaseUrl);
  const { db, close } = createDb(databaseUrl, { max: 4 });
  await seedRegistry(db);
  await seedDemo(db);
  if (options.catalog) {
    await seedTags(db);
    await seedIngredients(db);
    await seedCatalog(db);
  }

  const config = loadConfig({
    NODE_ENV: "test",
    APP_ORIGIN: ORIGIN,
    DATABASE_URL: databaseUrl,
    DEMO_MODE: options.demoMode === false ? "false" : "true",
    LOG_LEVEL: "error",
  });
  const app = createApp({ config, db });

  return {
    app,
    db,
    config,
    async dispose() {
      await close();
      await admin.unsafe(`drop database if exists ${name} with (force)`);
      await admin.end({ timeout: 5 });
    },
  };
}

type AppLike = { request: (input: string, init?: RequestInit) => Response | Promise<Response> };

/** A minimal browser: keeps the session cookie and sends our Origin on mutations. */
export class Client {
  cookie: string | null = null;
  private readonly app: AppLike;
  constructor(app: AppLike) {
    this.app = app;
  }

  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = { ...headers };
    if (this.cookie) h.cookie = this.cookie;
    if (method !== "GET" && !("origin" in h)) h.origin = ORIGIN;
    if (body !== undefined) h["content-type"] = "application/json";
    const res = await this.app.request(`/api/v1${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get("set-cookie");
    if (set) {
      const pair = set.split(";")[0]!;
      this.cookie = pair.endsWith("=") ? null : pair;
    }
    const text = await res.text();
    return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
  }

  async guest() {
    return this.req("POST", "/sessions/guest");
  }
}
