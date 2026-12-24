import { randomBytes } from "node:crypto";
import { createDb, runMigrations, seedCatalog, seedDemo, seedIngredients, seedRegistry, seedTags } from "@boh/db";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { saveKey } from "../src/ai/keys.ts";
import type { AiProvider } from "../src/ai/provider.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import type { Deps } from "../src/http/env.ts";

export const ORIGIN = "http://localhost:5173";

/** Synthetic, like every AI key in the tests: no provider ever gave them out. */
export const TEST_AI_KEYS_SECRET = "0123456789abcdef".repeat(4);
export const TEST_AI_KEY = "sk-test-chiave-finta-0000000000-wxyz";

/**
 * Integration tests run against a real PostgreSQL (spec §26.5): each test file
 * gets its own throwaway database inside the compose server, so parallel files
 * and parallel worktrees never share state.
 */
export async function createTestContext(
  options: {
    demoMode?: boolean;
    catalog?: boolean;
    env?: Record<string, string>;
    oidc?: Deps["oidc"];
    now?: () => Date;
    /** Lists recompute themselves on read, as in the app. Off by default: the tests of before ask for every recalculation. */
    autoRecalc?: boolean;
    places?: Deps["places"];
    openFoodFacts?: Deps["openFoodFacts"];
    transcriber?: Deps["transcriber"];
    aiProvider?: AiProvider;
    /** Every `account()` has its own AI key saved: what TikTok imports need (chiavi-ai.md). */
    aiKeys?: boolean;
    /** How long a write waits before Postgres looks whether it is blocked for good; 1 s otherwise. */
    deadlockTimeout?: string;
  } = {},
) {
  const adminUrl = process.env.TEST_DATABASE_URL;
  if (!adminUrl) throw new Error("TEST_DATABASE_URL non impostata: eval \"$(scripts/dev-env.sh)\"");
  const name = `bohfame_test_${randomBytes(6).toString("hex")}`;
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`create database ${name}`);
  if (options.deadlockTimeout) await admin.unsafe(`alter database ${name} set deadlock_timeout = '${options.deadlockTimeout}'`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const databaseUrl = url.toString();

  await runMigrations(databaseUrl);
  const { db, close } = createDb(databaseUrl, { max: 4 });
  await seedRegistry(db);
  await seedIngredients(db);
  await seedDemo(db);
  if (options.catalog) {
    await seedTags(db);
    await seedCatalog(db);
  }

  const config = loadConfig({
    NODE_ENV: "test",
    APP_ORIGIN: ORIGIN,
    DATABASE_URL: databaseUrl,
    DEMO_MODE: options.demoMode === false ? "false" : "true",
    LOG_LEVEL: "error",
    // Each test Client sends its own X-Forwarded-For, like distinct users behind Caddy.
    TRUST_PROXY: "true",
    AI_KEYS_SECRET: TEST_AI_KEYS_SECRET,
    // Nothing listens there: a test that forgets its fake provider can never reach the real one.
    AI_TEST_UPSTREAM: "http://127.0.0.1:1",
    ...options.env,
  });
  const app = createApp({ config, db, autoRecalc: options.autoRecalc ?? false, ...(options.oidc !== undefined ? { oidc: options.oidc } : {}), ...(options.now ? { now: options.now } : {}), ...(options.places ? { places: options.places } : {}), ...(options.openFoodFacts ? { openFoodFacts: options.openFoodFacts } : {}), ...(options.transcriber !== undefined ? { transcriber: options.transcriber } : {}), ...(options.aiProvider ? { aiProvider: options.aiProvider } : {}) });

  return {
    app,
    db,
    config,
    /**
     * A signed-in browser without the OIDC round trip (auth.test.ts covers that):
     * a fresh guest session whose principal becomes an account. Pantries, lists,
     * own recipes, private prices, favorites and history need one.
     */
    async account(c: Client = new Client(app)): Promise<Client> {
      const me = await c.guest();
      await db.execute(sql`update principals set kind = 'account' where id = ${me.json.principalId}`);
      if (options.aiKeys) await saveKey(db, TEST_AI_KEYS_SECRET, me.json.principalId, "anthropic", TEST_AI_KEY, new Date());
      return c;
    },
    /** A signed-in catalogue operator (`principal.kind === 'operator'`). */
    async operator(c: Client = new Client(app)): Promise<Client> {
      const me = await c.guest();
      await db.execute(sql`update principals set kind = 'operator' where id = ${me.json.principalId}`);
      return c;
    },
    /**
     * A guest holding pantries, lists or own recipes made before those needed an
     * account (18/12/2026): `fill` runs while the principal is an account, then
     * it goes back to being a guest. Signing in must bring that data back.
     */
    async legacyGuest(fill: (c: Client) => Promise<unknown>, c: Client = new Client(app)) {
      const me = await c.guest();
      const principalId = me.json.principalId as string;
      await db.execute(sql`update principals set kind = 'account' where id = ${principalId}`);
      await fill(c);
      await db.execute(sql`update principals set kind = 'guest' where id = ${principalId}`);
      return { c, principalId };
    },
    async dispose() {
      await close();
      await admin.unsafe(`drop database if exists ${name} with (force)`);
      await admin.end({ timeout: 5 });
    },
  };
}

type AppLike = { request: (input: string, init?: RequestInit) => Response | Promise<Response> };

const SESSION_COOKIE = "bohfame_session";

/** A minimal browser: keeps its cookies and sends our Origin on mutations. */
export class Client {
  readonly jar = new Map<string, string>();
  private readonly app: AppLike;
  /** This client's address (sent as X-Forwarded-For; the harness trusts the proxy header). */
  ip: string;
  constructor(app: AppLike, ip = `10.${randomBytes(1)[0]}.${randomBytes(1)[0]}.${1 + (randomBytes(1)[0]! % 254)}`) {
    this.app = app;
    this.ip = ip;
  }

  /** The session cookie as "name=value", or null. */
  get cookie(): string | null {
    const v = this.jar.get(SESSION_COOKIE);
    return v ? `${SESSION_COOKIE}=${v}` : null;
  }
  set cookie(pair: string | null) {
    if (!pair) this.jar.delete(SESSION_COOKIE);
    else this.jar.set(SESSION_COOKIE, pair.slice(pair.indexOf("=") + 1));
  }

  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    return this.send(method, path, body === undefined ? undefined : JSON.stringify(body), body === undefined ? headers : { ...headers, "content-type": "application/json" });
  }

  /** A raw body (a video upload), sent as the browser would. */
  async upload(path: string, bytes: Uint8Array, contentType = "video/mp4") {
    return this.send("POST", path, bytes, { "content-type": contentType, "content-length": String(bytes.length) });
  }

  private async send(method: string, path: string, body: string | Uint8Array | undefined, headers: Record<string, string>) {
    const h: Record<string, string> = { ...headers };
    if (this.jar.size && !("cookie" in h)) h.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    if (method !== "GET" && !("origin" in h)) h.origin = ORIGIN;
    if (!("x-forwarded-for" in h)) h["x-forwarded-for"] = this.ip;
    const res = await this.app.request(`/api/v1${path}`, { method, headers: h, body: body as RequestInit["body"] });
    for (const set of res.headers.getSetCookie()) {
      const pair = set.split(";")[0]!;
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      if (!value || /max-age=0/i.test(set)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    const text = await res.text();
    const isJson = (res.headers.get("content-type") ?? "").includes("json");
    return { status: res.status, headers: res.headers, json: text && isJson ? JSON.parse(text) : null };
  }

  async guest() {
    return this.req("POST", "/sessions/guest");
  }
}
