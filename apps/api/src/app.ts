import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { AppError, errorBody } from "./http/errors.ts";
import type { AppEnv, Deps } from "./http/env.ts";
import { createLogger, errorFields, type Logger } from "./log.ts";
import { authRoutes } from "./routes/auth.ts";
import { bookmarkRoutes } from "./routes/bookmarks.ts";
import { metaRoutes } from "./routes/catalog-meta.ts";
import { calendarRoutes } from "./routes/calendars.ts";
import { weekShoppingRoutes } from "./routes/week-shopping.ts";
import { guidedListRoutes } from "./routes/guided-list.ts";
import { mealCommentRoutes } from "./routes/meal-comments.ts";
import { mealOptionRoutes } from "./routes/meal-options.ts";
import { cookingRoutes } from "./routes/cooking.ts";
import { aiKeyRoutes } from "./routes/ai-keys.ts";
import { dietaryRoutes } from "./routes/dietary.ts";
import { wheelRoutes } from "./routes/wheel.ts";
import { houseRoutes } from "./routes/houses.ts";
import { importRoutes } from "./routes/imports.ts";
import { ingestRoutes } from "./routes/ingest.ts";
import { transcriptRoutes } from "./routes/transcripts.ts";
import { HttpTranscriberClient } from "./import/transcriber-client.ts";
import { listRoutes } from "./routes/lists.ts";
import { operatorCatalogRoutes } from "./routes/operator-catalog.ts";
import { operatorMergeRoutes } from "./routes/operator-merges.ts";
import { ownFoodRoutes } from "./routes/own-foods.ts";
import { pantryRoutes } from "./routes/pantries.ts";
import { stapleRoutes } from "./routes/staples.ts";
import { placeRoutes } from "./routes/places.ts";
import { priceRoutes } from "./routes/prices.ts";
import { quoteRoutes } from "./routes/quotes.ts";
import { recipeRoutes } from "./routes/recipes.ts";
import { recommendationRoutes } from "./routes/recommendations.ts";
import { recipeVoiceRoutes, voiceGeneratorRoutes } from "./routes/voice.ts";
import { roomRoutes } from "./routes/rooms.ts";
import { searchRoutes } from "./routes/search.ts";
import { sessionRoutes } from "./routes/session.ts";
import { storeProductRoutes } from "./routes/store-products.ts";
import { upstreamTransport } from "./import/runtime.ts";
import { SafeFetcher } from "./import/safe-fetch.ts";
import { OFF_USER_AGENT, OpenFoodFacts } from "./providers/open-food-facts.ts";
import { barcodeRoutes } from "./routes/barcodes.ts";
import { OsmClient, placesUserAgent } from "./places/osm.ts";
import { PlacesService } from "./places/service.ts";
import { requireSameOrigin } from "./security/origin.ts";
import { limitMutations, RateLimiter } from "./security/rate-limit.ts";
import { loadSession } from "./security/session.ts";

export function createApp(input: Deps) {
  const deps: Deps = { ...input, transcriber: input.transcriber !== undefined ? input.transcriber : defaultTranscriber(input.config) };
  const log = createLogger(deps.config.LOG_LEVEL);
  const app = new Hono<AppEnv>();
  const rateLimiter = deps.rateLimiter ?? new RateLimiter();

  app.use("*", async (c, next) => {
    c.set("deps", deps);
    c.set("rateLimiter", rateLimiter);
    c.set("requestId", randomUUID());
    c.header("X-Request-Id", c.get("requestId"));
    const started = performance.now();
    await next();
    // Path only: query strings and fragments may carry private data or tokens (spec §23.2).
    log.info("request", { requestId: c.get("requestId"), method: c.req.method, path: c.req.path, status: c.res.status, ms: Math.round(performance.now() - started) });
  });

  app.use(
    "*",
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        // 'wasm-unsafe-eval' lets the barcode reader compile its WebAssembly (served from
        // /assets); it does not allow eval of JavaScript (codice-a-barre.md, «Per chi scrive il
        // codice» B, «Sicurezza del sito»).
        scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", "data:", "https:"],
        connectSrc: ["'self'"],
        // The recorded steps: fetched with the session, played from memory.
        mediaSrc: ["'self'", "blob:"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
      // Only our own pages may ask for the camera (the barcode reader); no frame can.
      permissionsPolicy: { camera: ["self"] },
      referrerPolicy: "same-origin",
      xFrameOptions: "DENY",
      crossOriginEmbedderPolicy: false,
    }),
  );

  // Liveness never touches the database or providers (spec §24.4): a provider
  // outage or a slow database must not get the container restarted.
  app.get("/health", (c) => c.json({ status: "ok" }));
  // Readiness: the database answers within 2 s. `/ready` is the older name.
  const ready = async (c: Context<AppEnv>) => {
    c.header("Cache-Control", "no-store");
    try {
      await Promise.race([
        deps.db.execute(sql`select 1`),
        new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 2_000).unref()),
      ]);
      return c.json({ status: "ready", checks: { database: "ok" } });
    } catch {
      return c.json({ status: "not_ready", checks: { database: "unavailable" } }, 503);
    }
  };
  app.get("/health/ready", ready);
  app.get("/ready", ready);

  // Hidden bulk load (routes/ingest.ts): a script with a bearer token, not a browser, so it
  // stands outside the session, same-origin and per-principal limits of the API below.
  app.route("/api/v1/ingest", ingestRoutes(log));
  // Whoever generates the audio of the steps, with a key of its own (routes/voice.ts).
  app.route("/api/v1/voice", voiceGeneratorRoutes(log));

  const api = new Hono<AppEnv>();
  // Abuse limits run after the session is known, so they are keyed by principal (spec §23.6).
  api.use("*", requireSameOrigin, loadSession, limitMutations);
  api.route("/", sessionRoutes);
  api.route("/", authRoutes());
  api.route("/", pantryRoutes);
  api.route("/", stapleRoutes);
  api.route("/", recipeRoutes);
  api.route("/", recipeVoiceRoutes);
  api.route("/", importRoutes);
  api.route("/", bookmarkRoutes);
  api.route("/", transcriptRoutes);
  api.route("/", metaRoutes);
  api.route("/", priceRoutes);
  api.route("/", storeProductRoutes);
  api.route("/", placeRoutes(createPlaces(deps)));
  api.route("/", barcodeRoutes(createOpenFoodFacts(deps, log)));
  api.route("/", quoteRoutes);
  api.route("/", searchRoutes);
  api.route("/", recommendationRoutes);
  api.route("/", listRoutes);
  api.route("/", cookingRoutes);
  api.route("/", roomRoutes);
  api.route("/", dietaryRoutes);
  api.route("/", aiKeyRoutes);
  api.route("/", wheelRoutes);
  api.route("/", houseRoutes);
  api.route("/", calendarRoutes);
  api.route("/", weekShoppingRoutes);
  api.route("/", guidedListRoutes);
  api.route("/", mealCommentRoutes);
  api.route("/", mealOptionRoutes);
  api.route("/", operatorCatalogRoutes);
  api.route("/", operatorMergeRoutes);
  api.route("/", ownFoodRoutes);
  // A mounted sub-app's notFound is ignored by the parent, so unknown API paths get an explicit catch-all.
  api.all("*", (c) => c.json(errorBody(c, new AppError(404, "NOT_FOUND", "Questa risorsa non esiste.")), 404));
  app.route("/api/v1", api);

  app.onError((err, c) => {
    if (err instanceof AppError) return c.json(errorBody(c, err), err.status);
    log.error("unhandled", { requestId: c.get("requestId"), ...errorFields(err) });
    return c.json(errorBody(c, new AppError(500, "INTERNAL", "Qualcosa è andato storto da parte nostra. Riprova tra poco.", { retryable: true })), 500);
  });

  return app;
}

/** The transcriber on the internal network, when «Aggiungi il video» is on. */
export function defaultTranscriber(config: Deps["config"]): HttpTranscriberClient | null {
  return config.TRANSCRIBE_ENABLED && config.TRANSCRIBER_URL && config.TRANSCRIBER_TOKEN
    ? new HttpTranscriberClient(config.TRANSCRIBER_URL, config.TRANSCRIBER_TOKEN)
    : null;
}

/** «Negozi vicini»: one client per app, so the one-request-per-second limit of Nominatim holds. */
function createPlaces(deps: Deps): PlacesService | null {
  const { config } = deps;
  if (!config.OSM_PLACES_ENABLED) return null;
  const injected = config.PLACES_TEST_UPSTREAM ? upstreamTransport(config.PLACES_TEST_UPSTREAM) : null;
  const fetcher = new SafeFetcher({
    userAgent: placesUserAgent(config.APP_ORIGIN),
    resolver: deps.places?.resolver ?? injected?.resolver,
    transport: deps.places?.transport ?? injected?.transport,
  });
  const client = new OsmClient({ fetcher, overpassUrls: config.OSM_OVERPASS_URLS, nominatimUrl: config.OSM_NOMINATIM_URL, sleep: deps.places?.sleep });
  return new PlacesService({ db: deps.db, client, now: deps.now, budget: deps.places?.budget });
}

function createOpenFoodFacts(deps: Deps, log: Logger): OpenFoodFacts {
  const { config } = deps;
  return new OpenFoodFacts({
    db: deps.db,
    fetcher: new SafeFetcher({ userAgent: OFF_USER_AGENT, resolver: deps.openFoodFacts?.resolver, transport: deps.openFoodFacts?.transport }),
    enabled: config.OFF_LOOKUP_ENABLED,
    baseUrl: config.OFF_BASE_URL,
    now: deps.now,
    log,
  });
}

export type App = ReturnType<typeof createApp>;
