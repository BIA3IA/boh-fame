import type { RecipeInput } from "@boh/contracts";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { OidcClient } from "../src/auth/oidc.ts";
import { CLIENT_ID, createFakeOidc, ISSUER, type NextLogin } from "./fake-oidc.ts";
import { Client, createTestContext } from "./harness.ts";

/**
 * Sign in with PocketID (spec §17.1, OIDC with discovery) against an in-process
 * fake provider. Nothing here leaves the process.
 */

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let oidc: Awaited<ReturnType<typeof createFakeOidc>>;
beforeAll(async () => {
  oidc = await createFakeOidc();
  ctx = await createTestContext({ catalog: true, oidc: oidc.client });
});
afterAll(async () => ctx?.dispose());

let subCounter = 0;
const newSub = () => `pocketid-sub-${Date.now()}-${++subCounter}`;

function recipe(title: string): RecipeInput {
  return {
    title,
    description: null,
    yield: { raw: "2 persone", kind: "servings", value: "2" },
    times: { prepMinutes: 10, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: 20, totalIsDerived: false },
    difficulty: "easy",
    categories: [],
    occasions: [],
    attributes: [],
    ingredients: parseIngredientsText("200 g di spaghetti\nsale q.b."),
    steps: parseStepsText("Cuocete la pasta."),
  };
}

/** Full round trip: start → provider → callback. Returns the callback answer. */
async function signIn(c: Client, login: NextLogin, opts: { returnTo?: string; tamperState?: boolean } = {}) {
  const start = await c.req("GET", `/auth/oidc/start${opts.returnTo ? `?returnTo=${encodeURIComponent(opts.returnTo)}` : ""}`);
  expect(start.status).toBe(302);
  const { code, state } = oidc.approve(start.headers.get("location")!, login);
  return c.req("GET", `/auth/oidc/callback?code=${code}&state=${opts.tamperState ? `${state}x` : state}`);
}

const outcomeOf = (res: { headers: Headers }) => new URL(res.headers.get("location")!, "http://x").searchParams.get("accesso");

async function catalogRecipeIds(n: number): Promise<string[]> {
  const list = await new Client(ctx.app).req("GET", `/recipes?limit=${n}`);
  return list.json.items.map((r: { id: string }) => r.id);
}

describe("configuration", () => {
  it("reports the feature in /meta and answers 'non-configurato' when off", async () => {
    expect((await new Client(ctx.app).req("GET", "/meta")).json.auth).toEqual({ enabled: true, name: "PocketID" });
    const off = await createTestContext({ oidc: null });
    try {
      expect((await new Client(off.app).req("GET", "/meta")).json.auth).toEqual({ enabled: false, name: "PocketID" });
      const res = await new Client(off.app).req("GET", "/auth/oidc/start");
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe("/impostazioni?accesso=non-configurato");
    } finally {
      await off.dispose();
    }
  });

  it("is off by default and needs all three OIDC variables", async () => {
    const { loadConfig } = await import("../src/config.ts");
    const base = { DATABASE_URL: "postgres://x/y" };
    const oidc = { OIDC_ISSUER: "https://id.example.test", OIDC_CLIENT_ID: "a", OIDC_CLIENT_SECRET: "b" };
    expect(loadConfig(base).oidcEnabled).toBe(false);
    expect(loadConfig(base).OIDC_NAME).toBe("PocketID");
    expect(loadConfig({ ...base, ...oidc }).oidcEnabled).toBe(true);
    expect(loadConfig({ ...base, ...oidc, OIDC_NAME: " Casa ID " }).OIDC_NAME).toBe("Casa ID");
    expect(() => loadConfig({ ...base, OIDC_CLIENT_ID: "a", OIDC_CLIENT_SECRET: "b" })).toThrow(/insieme/);
    expect(() => loadConfig({ ...base, OIDC_ISSUER: oidc.OIDC_ISSUER })).toThrow(/insieme/);
    expect(() => loadConfig({ ...base, ...oidc, OIDC_ISSUER: "ftp://id.example.test" })).toThrow(/OIDC_ISSUER/);
    expect(() => loadConfig({ ...base, ...oidc, OIDC_ISSUER: "https://id.example.test/?x=1" })).toThrow(/query/);
    expect(() => loadConfig({ ...base, AUTH_ALLOWED_EMAILS: "non-una-email" })).toThrow(/AUTH_ALLOWED_EMAILS/);
    expect(loadConfig({ ...base, AUTH_ALLOWED_EMAILS: " Tu@Example.com, amica@example.com " }).authAllowedEmails).toEqual(["tu@example.com", "amica@example.com"]);
    // http only outside production (a local provider, the E2E fake).
    expect(loadConfig({ ...base, ...oidc, OIDC_ISSUER: "http://127.0.0.1:9" }).oidcEnabled).toBe(true);
    const prod = { ...base, NODE_ENV: "production", APP_ORIGIN: "https://boh.example" };
    expect(loadConfig({ ...prod, ...oidc }).oidcEnabled).toBe(true);
    expect(() => loadConfig({ ...prod, ...oidc, OIDC_ISSUER: "http://127.0.0.1:9" })).toThrow(/https/);
  });
});

describe("authorization request", () => {
  it("uses the code flow with PKCE S256, state, nonce and minimal scopes", async () => {
    const c = new Client(ctx.app);
    const res = await c.req("GET", "/auth/oidc/start?returnTo=/ricette");
    expect(res.status).toBe(302);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const url = new URL(res.headers.get("location")!);
    expect(url.origin + url.pathname).toBe(`${ISSUER}/authorize`);
    const p = url.searchParams;
    expect(p.get("response_type")).toBe("code");
    expect(p.get("client_id")).toBe(CLIENT_ID);
    expect(p.get("redirect_uri")).toBe("http://localhost:5173/api/v1/auth/oidc/callback");
    expect(p.get("scope")).toBe("openid email");
    expect(p.get("code_challenge_method")).toBe("S256");
    expect(p.get("code_challenge")).toMatch(/^[\w-]{43}$/);
    expect(p.get("state")).toMatch(/^[\w-]{43}$/);
    expect(p.get("nonce")).toMatch(/^[\w-]{43}$/);
    // PocketID asks for the passkey itself: no prompt=select_account (a Google-ism).
    expect(p.has("prompt")).toBe(false);
    // The attempt cookie is HttpOnly and short-lived; no session is created yet.
    const set = res.headers.getSetCookie().join("\n");
    expect(set).toMatch(/bohfame_login=.*HttpOnly/i);
    expect(set).toMatch(/Max-Age=600/i);
    expect(c.cookie).toBeNull();
  });

  it("refuses a sign-in started from another site", async () => {
    const res = await new Client(ctx.app).req("GET", "/auth/oidc/start", undefined, { "sec-fetch-site": "cross-site" });
    expect(res.status).toBe(303);
    expect(outcomeOf(res)).toBe("errore");
  });

  it("only returns to same-site paths of the web app", async () => {
    const { safeReturnTo } = await import("../src/routes/auth.ts");
    expect(safeReturnTo("/ricette?q=pasta")).toBe("/ricette?q=pasta");
    for (const bad of ["//evil.example", "https://evil.example", "/\\evil.example", "/api/v1/me", "ricette", "/a b"]) {
      expect(safeReturnTo(bad)).toBe("/impostazioni");
    }
  });
});

describe("callback validation", () => {
  it("rejects a state that does not match (and consumes the attempt)", async () => {
    const c = new Client(ctx.app);
    const res = await signIn(c, { sub: newSub() }, { tamperState: true });
    expect(res.status).toBe(303);
    expect(outcomeOf(res)).toBe("scaduto");
    expect(c.cookie).toBeNull();
    expect(c.jar.has("bohfame_login")).toBe(false);
  });

  it("rejects a callback opened in a browser that did not start the sign-in (login CSRF)", async () => {
    const victim = new Client(ctx.app);
    const attacker = new Client(ctx.app);
    const start = await attacker.req("GET", "/auth/oidc/start");
    const { code, state } = oidc.approve(start.headers.get("location")!, { sub: newSub() });
    const res = await victim.req("GET", `/auth/oidc/callback?code=${code}&state=${state}`);
    expect(outcomeOf(res)).toBe("scaduto");
    expect(victim.cookie).toBeNull();
  });

  it("is single use: replaying the callback does nothing", async () => {
    const c = new Client(ctx.app);
    const start = await c.req("GET", "/auth/oidc/start");
    const loginCookie = c.jar.get("bohfame_login")!;
    const { code, state } = oidc.approve(start.headers.get("location")!, { sub: newSub() });
    expect(outcomeOf(await c.req("GET", `/auth/oidc/callback?code=${code}&state=${state}`))).toBe("ok");
    const replay = new Client(ctx.app);
    replay.jar.set("bohfame_login", loginCookie);
    expect(outcomeOf(await replay.req("GET", `/auth/oidc/callback?code=${code}&state=${state}`))).toBe("scaduto");
  });

  it("treats a cancelled consent as 'annullato'", async () => {
    const c = new Client(ctx.app);
    const start = await c.req("GET", "/auth/oidc/start");
    const state = new URL(start.headers.get("location")!).searchParams.get("state");
    const res = await c.req("GET", `/auth/oidc/callback?error=access_denied&state=${state}`);
    expect(outcomeOf(res)).toBe("annullato");
  });

  it.each([
    ["a wrong nonce", { claims: { nonce: "not-the-one" } }],
    ["a wrong audience", { claims: { aud: "someone-else.apps.example" } }],
    ["a wrong issuer", { claims: { iss: "https://evil.example" } }],
    ["an expired token", { claims: { iat: 1_000_000, exp: 1_000_100 } }],
    ["an untrusted signature", { foreignKey: true }],
    ["several audiences without azp", { claims: { aud: [CLIENT_ID, "other"] } }],
    ["an HS256 signature (shared secret)", { alg: "HS256" }],
    ["an unsigned token (alg none)", { alg: "none" }],
  ] as Array<[string, Omit<NextLogin, "sub">]>)("rejects %s", async (_label, login) => {
    const c = new Client(ctx.app);
    const res = await signIn(c, { sub: newSub(), ...login });
    expect(outcomeOf(res)).toBe("errore");
    expect(c.cookie).toBeNull();
  });

  it.each(["PS256", "ES256", "EdDSA", "ML-DSA-65"] as const)("accepts an ID token signed with %s (PocketID per-client or rotated keys)", async (alg) => {
    const c = new Client(ctx.app);
    expect(outcomeOf(await signIn(c, { sub: newSub(), email: "chiave@example.com", alg }))).toBe("ok");
    expect((await c.req("GET", "/me")).json.account).toEqual({ provider: "pocketid", email: "chiave@example.com" });
  });

  it.each([
    ["an unverified email", { email_verified: false }],
    ["no email_verified claim", { email_verified: null }],
    ["no email at all", { email: null, email_verified: null }],
  ] as Array<[string, Omit<NextLogin, "sub">]>)("without an allowlist, signs in with %s and keeps no address", async (_label, login) => {
    const c = new Client(ctx.app);
    expect(outcomeOf(await signIn(c, { sub: newSub(), email: "nonverificata@example.com", ...login }))).toBe("ok");
    expect((await c.req("GET", "/me")).json).toMatchObject({ kind: "account", account: { provider: "pocketid", email: null } });
  });

  it("sends the PKCE verifier and our credentials to the token endpoint", async () => {
    const before = oidc.tokenRequests.length;
    await signIn(new Client(ctx.app), { sub: newSub() });
    const form = oidc.tokenRequests[before]!;
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code_verifier")).toMatch(/^[\w-]{64}$/);
    expect(form.get("redirect_uri")).toBe("http://localhost:5173/api/v1/auth/oidc/callback");
  });
});

describe("allowlist (AUTH_ALLOWED_EMAILS)", () => {
  let allow: Awaited<ReturnType<typeof createTestContext>>;
  beforeAll(async () => {
    allow = await createTestContext({ oidc: oidc.client, env: { AUTH_ALLOWED_EMAILS: "amica@example.com" } });
  });
  afterAll(async () => allow?.dispose());

  it("lets only the listed verified emails in, case-insensitively", async () => {
    const refused = new Client(allow.app);
    await refused.guest();
    const start = await refused.req("GET", "/auth/oidc/start");
    const a = oidc.approve(start.headers.get("location")!, { sub: newSub(), email: "sconosciuto@example.com" });
    expect(outcomeOf(await refused.req("GET", `/auth/oidc/callback?code=${a.code}&state=${a.state}`))).toBe("non-ammesso");
    // The guest stays a guest, with its session.
    expect((await refused.req("GET", "/me")).json).toMatchObject({ kind: "guest", account: null });

    const ok = new Client(allow.app);
    const s2 = await ok.req("GET", "/auth/oidc/start");
    const b = oidc.approve(s2.headers.get("location")!, { sub: newSub(), email: "Amica@Example.com" });
    expect(outcomeOf(await ok.req("GET", `/auth/oidc/callback?code=${b.code}&state=${b.state}`))).toBe("ok");
    expect((await ok.req("GET", "/me")).json.account).toEqual({ provider: "pocketid", email: "amica@example.com" });
  });

  it.each([
    ["an unverified email", { email: "amica@example.com", email_verified: false }],
    ["no email_verified claim", { email: "amica@example.com", email_verified: null }],
    ["no email at all", { email: null, email_verified: null }],
  ] as Array<[string, Omit<NextLogin, "sub">]>)("refuses %s as 'non-verificato' when the list is set", async (_label, login) => {
    const c = new Client(allow.app);
    const start = await c.req("GET", "/auth/oidc/start");
    const a = oidc.approve(start.headers.get("location")!, { sub: newSub(), ...login });
    expect(outcomeOf(await c.req("GET", `/auth/oidc/callback?code=${a.code}&state=${a.state}`))).toBe("non-verificato");
    expect(c.cookie).toBeNull();
  });
});

describe("discovery", () => {
  /** Another app on the same database, with its own OIDC client (and so its own caches). */
  const appWith = (client: OidcClient) => createApp({ config: ctx.config, db: ctx.db, oidc: client });

  it("discovers the provider once and reuses it for every sign-in", async () => {
    const fresh = await createFakeOidc();
    const app = appWith(fresh.client);
    expect(fresh.requests.discovery).toBe(0); // lazy: nothing at startup
    for (let i = 0; i < 3; i++) {
      const c = new Client(app);
      const start = await c.req("GET", "/auth/oidc/start");
      const { code, state } = fresh.approve(start.headers.get("location")!, { sub: newSub() });
      expect(outcomeOf(await c.req("GET", `/auth/oidc/callback?code=${code}&state=${state}`))).toBe("ok");
    }
    expect(fresh.requests.discovery).toBe(1);
    expect(fresh.requests.jwks).toBe(1);
  });

  it("answers 'errore' without storing an attempt when the issuer does not match, and tries again next time", async () => {
    const wrong = await createFakeOidc({ discovery: { issuer: "https://somebody-else.example" } });
    const app = appWith(wrong.client);
    for (let i = 1; i <= 2; i++) {
      const c = new Client(app);
      const res = await c.req("GET", "/auth/oidc/start?returnTo=/ricette");
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe("/ricette?accesso=errore");
      expect(c.jar.has("bohfame_login")).toBe(false);
      expect(wrong.requests.discovery).toBe(i); // a failure is not cached
    }
  });

  it("recovers once an unreachable provider comes back", async () => {
    const fake = await createFakeOidc();
    let down = true;
    const flaky: typeof fetch = async (input, init) => {
      if (down) throw new TypeError("fetch failed");
      return fake.fetch(input, init);
    };
    const client = new OidcClient({ issuer: ISSUER, clientId: CLIENT_ID, clientSecret: "test-secret", redirectUri: "http://localhost:5173/api/v1/auth/oidc/callback", fetch: flaky });
    const app = appWith(client);
    const c = new Client(app);
    expect(outcomeOf(await c.req("GET", "/auth/oidc/start"))).toBe("errore");
    down = false;
    const start = await c.req("GET", "/auth/oidc/start");
    expect(start.status).toBe(302);
    const { code, state } = fake.approve(start.headers.get("location")!, { sub: newSub() });
    expect(outcomeOf(await c.req("GET", `/auth/oidc/callback?code=${code}&state=${state}`))).toBe("ok");
  });
});

describe("accounts", () => {
  it("upgrades a guest in place: same data, rotated session, longer retention", async () => {
    // A guest's pantry from before pantries needed an account: hidden, not lost.
    const { c, principalId } = await ctx.legacyGuest((g) => g.req("POST", "/pantries", { name: "Casa" }));
    expect((await c.req("GET", "/pantries")).json.error.code).toBe("ACCOUNT_REQUIRED");
    const oldCookie = c.cookie!;
    const res = await signIn(c, { sub: newSub(), email: "Tu@Example.com" }, { returnTo: "/ricette" });
    expect(res.headers.get("location")).toBe("/ricette?accesso=ok");
    expect(c.cookie).not.toBe(oldCookie);

    const me = await c.req("GET", "/me");
    expect(me.json).toMatchObject({ principalId, kind: "account", account: { provider: "pocketid", email: "tu@example.com" } });
    expect((await c.req("GET", "/pantries")).json.items).toHaveLength(1);
    // No fixation: the token from before the sign-in is dead.
    const stale = new Client(ctx.app);
    stale.cookie = oldCookie;
    expect((await stale.req("GET", "/me")).status).toBe(401);
    // Accounts outlive the 90-day guest window (ACCOUNT_IDLE_DAYS, default 730).
    const [row] = await ctx.db.execute<{ days: number }>(
      sql`select extract(day from expires_at - now())::int as days from principals where id = ${principalId}`,
    );
    expect(row!.days).toBeGreaterThan(700);
  });

  it("never exposes tokens or the provider subject in /me or the export", async () => {
    const c = new Client(ctx.app);
    const sub = newSub();
    await signIn(c, { sub, email: "privata@example.com" });
    const me = JSON.stringify((await c.req("GET", "/me")).json);
    const exp = await c.req("GET", "/me/export");
    expect(exp.json.account).toMatchObject({ provider: "pocketid" });
    for (const body of [me, JSON.stringify(exp.json)]) {
      expect(body).not.toContain(sub);
      expect(body).not.toMatch(/id_token|eyJ/);
      expect(body).not.toContain(c.cookie!.split("=")[1]!);
    }
  });

  it("gives the same data on a second device", async () => {
    const sub = newSub();
    const phone = new Client(ctx.app);
    await signIn(phone, { sub });
    await phone.req("POST", "/pantries", { name: "Dispensa condivisa" });
    const laptop = new Client(ctx.app);
    expect(outcomeOf(await signIn(laptop, { sub }))).toBe("ok");
    expect((await laptop.req("GET", "/me")).json.principalId).toBe((await phone.req("GET", "/me")).json.principalId);
    expect((await laptop.req("GET", "/pantries")).json.items.map((p: { name: string }) => p.name)).toEqual(["Dispensa condivisa"]);
  });

  it("merges a guest into an existing account: favorites united, pantries kept apart, same recipe folded", async () => {
    const [r1, r2, r3] = await catalogRecipeIds(3);
    const sub = newSub();
    const laptop = new Client(ctx.app);
    await signIn(laptop, { sub });
    const accountId = (await laptop.req("GET", "/me")).json.principalId;
    await laptop.req("POST", "/pantries", { name: "Casa" });
    await laptop.req("PUT", `/favorites/${r1}`);
    await laptop.req("PUT", `/favorites/${r2}`);
    const accRecipe = await laptop.req("POST", "/recipes", recipe("Spaghetti della proprietaria"));
    expect(accRecipe.status).toBe(201);

    // What the phone saved as a guest before these features needed an account.
    let guestOnly!: Awaited<ReturnType<Client["req"]>>;
    let guestSame!: Awaited<ReturnType<Client["req"]>>;
    const { c: phone, principalId: guestId } = await ctx.legacyGuest(async (g) => {
      await g.req("POST", "/pantries", { name: "Casa" });
      await g.req("PUT", `/favorites/${r2}`); // conflicting favorite
      await g.req("PUT", `/favorites/${r3}`);
      guestOnly = await g.req("POST", "/recipes", recipe("Torta del telefono"));
      guestSame = await g.req("POST", "/recipes", recipe("Spaghetti dal telefono"));
      await g.req("PATCH", "/me/preferences", { theme: "light", expectedVersion: 0 });
    });
    // Simulate the same imported page saved on both sides.
    await ctx.db.execute(sql`
      update recipes set source_id = (select id from recipe_sources where key = 'giallozafferano'),
        canonical_url = 'https://ricette.giallozafferano.it/Spaghetti.html', external_id = '/Spaghetti.html'
      where id in (${accRecipe.json.id}, ${guestSame.json.id})`);

    const res = await signIn(phone, { sub });
    expect(outcomeOf(res)).toBe("ok");
    const me = (await phone.req("GET", "/me")).json;
    expect(me.principalId).toBe(accountId);
    // The account keeps its own preferences.
    expect(me.preferences.theme).toBe("system");

    const favs = (await phone.req("GET", "/favorites")).json.items.map((r: { id: string }) => r.id).sort();
    expect(favs).toEqual([r1, r2, r3].sort());
    const pantries = (await phone.req("GET", "/pantries")).json.items;
    expect(pantries).toHaveLength(2); // never summed: they may be copies of the same goods

    expect((await phone.req("GET", `/recipes/${guestOnly.json.id}`)).status).toBe(200);
    expect((await phone.req("GET", `/recipes/${guestSame.json.id}`)).status).toBe(404);
    const folded = await phone.req("GET", `/recipes/${accRecipe.json.id}`);
    expect(folded.status).toBe(200);
    expect(folded.json.title).toBe("Spaghetti dal telefono"); // the most recently changed copy is current
    const [{ n } = { n: 0 }] = await ctx.db.execute<{ n: number }>(
      sql`select count(*)::int as n from recipe_versions where recipe_id = ${accRecipe.json.id}`,
    );
    expect(n).toBe(2);

    const [{ left } = { left: -1 }] = await ctx.db.execute<{ left: number }>(sql`select count(*)::int as left from principals where id = ${guestId}`);
    expect(left).toBe(0);
    // The guest's old cookie is gone with the guest.
    expect((await laptop.req("GET", "/favorites")).json.items).toHaveLength(3);
  });

  it("merges a guest's stores, prices and product matches (M3) without a unique conflict", async () => {
    const sub = newSub();
    const laptop = new Client(ctx.app);
    await signIn(laptop, { sub });
    const suggest = await laptop.req("GET", "/ingredients/suggest?q=pasta");
    const ingredientId = (suggest.json.items as Array<{ id: string }>)[0]!.id;
    const today = new Date().toISOString().slice(0, 10);
    const mine = await laptop.req("POST", "/price-observations/manual", {
      newContext: { storeName: "Alimentari sotto casa", city: "Milano", postalCode: "20121" },
      newProduct: { ingredientId, name: "Fusilli", brand: null, packageQuantity: { value: "500", unit: "g" } },
      priceCents: 135,
      observedOn: today,
    });
    expect(mine.status).toBe(201);
    const productId = mine.json.product.id as string;

    let theirs!: Awaited<ReturnType<Client["req"]>>;
    const { c: phone, principalId: guestId } = await ctx.legacyGuest(async (g) => {
      theirs = await g.req("POST", "/price-observations/manual", {
        newContext: { storeName: "Bottega in montagna", city: "San Giorgio Scarampi", postalCode: "14059" },
        newProduct: { ingredientId, name: "Penne", brand: null, packageQuantity: { value: "1", unit: "kg" } },
        priceCents: 210,
        observedOn: today,
      });
    });
    expect(theirs.status).toBe(201);
    // As a guest the private store is hidden, not gone.
    expect(((await phone.req("GET", "/sales-contexts")).json.items as Array<{ id: string }>).map((c) => c.id)).not.toContain(theirs.json.context.id);
    // The guest also matched the account's product to the same ingredient (as if shared earlier).
    await ctx.db.execute(sql`
      insert into product_matches (product_id, ingredient_id, scope, owner_principal_id)
      values (${productId}, ${ingredientId}, 'private', ${guestId})`);

    expect(outcomeOf(await signIn(phone, { sub }))).toBe("ok");
    const contexts = (await phone.req("GET", "/sales-contexts")).json.items as Array<{ id: string }>;
    expect(contexts.map((c) => c.id)).toEqual(expect.arrayContaining([mine.json.context.id, theirs.json.context.id]));
    const [{ n } = { n: -1 }] = await ctx.db.execute<{ n: number }>(
      sql`select count(*)::int as n from product_matches where product_id = ${productId} and ingredient_id = ${ingredientId}`,
    );
    expect(n).toBe(1);
  });

  it("merges cooking progress on the same recipe (M4): the most recent wins, no unique conflict", async () => {
    const [recipeId] = await catalogRecipeIds(1);
    const sub = newSub();
    const laptop = new Client(ctx.app);
    await signIn(laptop, { sub });
    const detail = (await laptop.req("GET", `/recipes/${recipeId}`)).json;
    const versionId = detail.shownVersion.id as string;
    expect(versionId).toBeTruthy();
    expect((await laptop.req("PUT", `/cooking-progress/${versionId}`, { stepIndex: 1, timers: [] })).status).toBe(200);

    const phone = new Client(ctx.app);
    await phone.guest();
    expect((await phone.req("PUT", `/cooking-progress/${versionId}`, { stepIndex: 3, timers: [] })).status).toBe(200);

    expect(outcomeOf(await signIn(phone, { sub }))).toBe("ok");
    const progress = await phone.req("GET", `/cooking-progress/${versionId}`);
    expect(progress.status).toBe(200);
    expect(progress.json.stepIndex).toBe(3);
  });

  it("merges personal corrections of the same recipe line (alimenti.md §3.4): the account's wins, no unique conflict", async () => {
    const sub = newSub();
    const laptop = new Client(ctx.app);
    await signIn(laptop, { sub });
    const accountId = (await laptop.req("GET", "/me")).json.principalId as string;
    const { c: phone, principalId: guestId } = await ctx.legacyGuest(async () => {});
    const [line] = await ctx.db.execute<{ id: string }>(sql`select id from recipe_ingredients order by id limit 1`);
    const [a, b] = await ctx.db.execute<{ id: string }>(sql`select id from ingredients order by key limit 2`);
    await ctx.db.execute(sql`
      insert into recipe_ingredient_corrections (principal_id, recipe_ingredient_id, ingredient_id)
      values (${accountId}, ${line!.id}, ${a!.id}), (${guestId}, ${line!.id}, ${b!.id})`);

    expect(outcomeOf(await signIn(phone, { sub }))).toBe("ok");
    const rows = await ctx.db.execute<{ principal_id: string; ingredient_id: string }>(
      sql`select principal_id, ingredient_id from recipe_ingredient_corrections where recipe_ingredient_id = ${line!.id}`,
    );
    expect(rows).toEqual([{ principal_id: accountId, ingredient_id: a!.id }]);
  });

  it("re-points lists, quotes and cooking records of a folded guest recipe to the account's copy (M4)", async () => {
    const sub = newSub();
    const laptop = new Client(ctx.app);
    await signIn(laptop, { sub });
    const accRecipe = (await laptop.req("POST", "/recipes", recipe("Spaghetti del portatile"))).json;
    const contextId = ((await laptop.req("GET", "/sales-contexts")).json.items as Array<{ id: string }>)[0]!.id;
    // The guest's recipe, list, quote and history predate accounts being required.
    let guestRecipe!: { id: string; shownVersion: { id: string } };
    let list!: Awaited<ReturnType<Client["req"]>>;
    let quote!: Awaited<ReturnType<Client["req"]>>;
    let cooked!: Awaited<ReturnType<Client["req"]>>;
    const { c: phone, principalId: guest } = await ctx.legacyGuest(async (g) => {
      guestRecipe = (await g.req("POST", "/recipes", recipe("Spaghetti del telefono"))).json;
      const v = guestRecipe.shownVersion.id;
      list = await g.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: v }], salesContextId: contextId });
      quote = await g.req("POST", "/quotes", { recipes: [{ recipeVersionId: v }], salesContextId: contextId });
      cooked = await g.req("POST", "/cooking-records", { operationId: "merge-m4-cook-1", recipeVersionId: v, feedback: "again" });
      await g.req("PUT", `/cooking-progress/${v}`, { stepIndex: 1, timers: [] });
    });
    const guestVersion = guestRecipe.shownVersion.id;
    expect(list.status).toBe(201);
    expect(quote.status).toBe(201);
    expect(cooked.status).toBe(201);
    await ctx.db.execute(sql`
      update recipes set source_id = (select id from recipe_sources where key = 'giallozafferano'),
        canonical_url = 'https://ricette.giallozafferano.it/Spaghetti-M4.html', external_id = '/Spaghetti-M4.html'
      where id in (${accRecipe.id}, ${guestRecipe.id})`);

    expect(outcomeOf(await signIn(phone, { sub }))).toBe("ok");
    expect((await phone.req("GET", "/me")).json.principalId).not.toBe(guest);
    // The guest copy is folded into the account's recipe; its revision keeps its id.
    expect((await phone.req("GET", `/recipes/${guestRecipe.id}`)).status).toBe(404);
    const merged = (await phone.req("GET", `/shopping-lists/${list.json.id}`)).json;
    expect(merged.selections).toHaveLength(1);
    expect(merged.selections[0]).toMatchObject({ recipeId: accRecipe.id, recipeVersionId: guestVersion });
    expect((await phone.req("GET", `/quotes/${quote.json.quoteId}`)).status).toBe(200);
    const history = (await phone.req("GET", "/cooking-records")).json.items as Array<{ id: string; recipeId: string; recipe: { id: string } | null }>;
    expect(history.find((h) => h.id === cooked.json.record.id)).toMatchObject({ recipeId: accRecipe.id, recipe: { id: accRecipe.id } });
    expect((await phone.req("GET", `/cooking-progress/${guestVersion}`)).json.stepIndex).toBe(1);
    // A recalculation of the merged list still works on the folded recipe.
    const preview = await phone.req("POST", `/shopping-lists/${list.json.id}/recalculate`, { recipes: [{ recipeVersionId: guestVersion }], salesContextId: contextId });
    expect(preview.status).toBe(201);
    // Replaying the guest's "Ho cucinato" from the same browser does not add a second record.
    const replay = await phone.req("POST", "/cooking-records", { operationId: "merge-m4-cook-1", recipeVersionId: guestVersion, feedback: "again" });
    expect(replay.status).toBe(200);
    expect(replay.json.replayed).toBe(true);
  });

  it("merges room memberships (M5): one membership per room survives, the host keeps the room", async () => {
    const sub = newSub();
    const laptop = new Client(ctx.app);
    await signIn(laptop, { sub });
    const phone = new Client(ctx.app);
    await phone.guest();

    // Room 1: the account is host, the guest (same person, other device) joined as member.
    const r1 = (await laptop.req("POST", "/rooms", { displayName: "Anna" })).json;
    expect((await phone.req("POST", "/rooms/join", { token: r1.inviteToken, displayName: "Anna dal telefono" })).status).toBe(200);
    // Room 2: the guest is host, the account joined as member.
    const r2 = (await phone.req("POST", "/rooms", { displayName: "Anna" })).json;
    expect((await laptop.req("POST", "/rooms/join", { token: r2.inviteToken, displayName: "Anna dal portatile" })).status).toBe(200);

    expect(outcomeOf(await signIn(phone, { sub }))).toBe("ok");
    const one = await phone.req("GET", `/rooms/${r1.room.id}`);
    const two = await phone.req("GET", `/rooms/${r2.room.id}`);
    expect(one.status).toBe(200);
    expect(two.status).toBe(200);
    expect(one.json.me.role).toBe("host");
    expect(two.json.me.role).toBe("host");
    expect(one.json.members).toHaveLength(1);
    expect(two.json.members).toHaveLength(1);
  });

  it("switches to another account without merging accounts", async () => {
    const c = new Client(ctx.app);
    await signIn(c, { sub: newSub() });
    const first = (await c.req("GET", "/me")).json.principalId;
    await c.req("POST", "/pantries", { name: "Del primo" });
    await signIn(c, { sub: newSub() });
    const second = (await c.req("GET", "/me")).json;
    expect(second.principalId).not.toBe(first);
    expect((await c.req("GET", "/pantries")).json.items).toHaveLength(0);
  });

  it("logs out this browser only, and refuses a cross-site logout (CSRF)", async () => {
    const sub = newSub();
    const a = new Client(ctx.app);
    const b = new Client(ctx.app);
    await signIn(a, { sub });
    await signIn(b, { sub });

    const csrf = await a.req("POST", "/auth/logout", undefined, { origin: "https://evil.example" });
    expect(csrf.status).toBe(403);
    const noOrigin = await a.req("POST", "/auth/logout", undefined, { origin: "" });
    expect(noOrigin.status).toBe(403);
    expect((await a.req("GET", "/me")).status).toBe(200);

    const out = await a.req("POST", "/auth/logout");
    expect(out.status).toBe(204);
    expect(a.cookie).toBeNull();
    expect((await a.req("GET", "/me")).status).toBe(401);
    expect((await b.req("GET", "/me")).status).toBe(200);
  });

  it("deletes the account and its identity with DELETE /me/data", async () => {
    const sub = newSub();
    const c = new Client(ctx.app);
    await signIn(c, { sub });
    const id = (await c.req("GET", "/me")).json.principalId;
    expect((await c.req("DELETE", "/me/data", { confirm: true })).status).toBe(204);
    const [{ n } = { n: -1 }] = await ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from auth_identities where subject = ${sub}`);
    expect(n).toBe(0);
    // Signing in again starts a brand-new, empty account.
    const again = new Client(ctx.app);
    await signIn(again, { sub });
    expect((await again.req("GET", "/me")).json.principalId).not.toBe(id);
  });
});
