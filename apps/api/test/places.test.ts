import { readFileSync } from "node:fs";
import type { NearbyResult, SalesContext } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { areaCell } from "@boh/domain";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Resolver, SafeFetcher, type Transport } from "../src/import/safe-fetch.ts";
import { runRetention } from "../src/jobs/retention.ts";
import {
  mapOverpassElement,
  NOMINATIM_MAX_WAIT_MS,
  NOMINATIM_MIN_INTERVAL_MS,
  nominatimUrl,
  OsmClient,
  OVERPASS_MAX_PARALLEL,
  OVERPASS_MAX_WAITING,
  OVERPASS_RADIUS_M,
  overpassQuery,
  parseNominatim,
  parseOverpass,
  PlacesUnavailableError,
  placesUserAgent,
} from "../src/places/osm.ts";
import { MAX_PRIVATE_STORES } from "../src/pricing/private-stores.ts";
import { placeKey, PLACE_CACHE_TTL, shopsKey, UPSTREAM_BUDGET } from "../src/places/service.ts";
import { Client, createTestContext, ORIGIN } from "./harness.ts";

/**
 * «Negozi vicini» (docs/decisions.md, 18/12/2026): OpenStreetMap answers are
 * synthetic fixtures (fixtures/osm/), and no request leaves the process.
 */

const fixtureText = (name: string) => readFileSync(new URL(`./fixtures/osm/${name}`, import.meta.url), "utf8");
const fixture = (name: string) => JSON.parse(fixtureText(name));

/** Somewhere in the fixtures' synthetic village; the cell centre is 45.47,9.19. */
const HERE = { lat: 45.4712, lon: 9.1874 };
const DAY = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Parsing (unit)
// ---------------------------------------------------------------------------

describe("Overpass answers (unit)", () => {
  it("reads shops with brand, chain, address and kind, each once", () => {
    const shops = parseOverpass(fixture("overpass-borgo.json"));
    expect(shops.map((x) => x.osmId)).toEqual([
      "node/9000000001",
      "node/9000000002",
      "way/9000000003",
      "relation/9000000004",
      "node/9000000005",
      "node/9000000008",
    ]);
    const byId = new Map(shops.map((x) => [x.osmId, x]));
    expect(byId.get("node/9000000001")).toEqual({
      osmId: "node/9000000001",
      name: "Esselunga",
      brand: "Esselunga",
      chain: "Esselunga",
      kind: "supermarket",
      address: "Via Finta 1",
      city: "Borgo Finto",
      postalCode: "20121",
      lat: 45.472,
      lon: 9.188,
    });
    // No brand tag: the chain comes from the name, and is shown as the brand.
    expect(byId.get("node/9000000002")).toMatchObject({ name: "Conad City", brand: "Conad", chain: "Conad", kind: "convenience", address: "Corso Inventato 12", postalCode: "20121", city: null });
    // Ways and relations use their centre; a village address without a street keeps the place.
    expect(byId.get("way/9000000003")).toMatchObject({ lat: 45.48, lon: 9.2, address: "Località Prova", brand: null, chain: null });
    expect(byId.get("relation/9000000004")).toMatchObject({ chain: "Lidl", lat: 45.49 });
    // A shop without a name but with an address keeps a plain name.
    expect(byId.get("node/9000000005")).toMatchObject({ name: "Alimentari", address: "Via Senza Nome 3" });
    // Never anything that is not a shop field (phone numbers, opening hours…).
    expect(JSON.stringify(shops)).not.toContain("+39");
  });

  it("skips what cannot be shown", () => {
    expect(mapOverpassElement({ type: "node", id: 1, lat: 45, lon: 9, tags: { shop: "bakery", name: "Forno" } })).toBeNull();
    expect(mapOverpassElement({ type: "node", id: 1, lat: 45, lon: 9, tags: { shop: "convenience" } })).toBeNull();
    expect(mapOverpassElement({ type: "way", id: 1, tags: { shop: "supermarket", name: "Senza centro" } })).toBeNull();
    expect(mapOverpassElement({ type: "node", id: 1, lat: 95, lon: 9, tags: { shop: "supermarket", name: "X" } })).toBeNull();
    expect(mapOverpassElement({ type: "area", id: 1, lat: 45, lon: 9, tags: { shop: "supermarket", name: "X" } })).toBeNull();
    expect(mapOverpassElement("rubbish")).toBeNull();
  });

  it("refuses a partial answer and a wrong shape", () => {
    expect(() => parseOverpass(fixture("overpass-remark.json"))).toThrow(PlacesUnavailableError);
    expect(() => parseOverpass({ nope: true })).toThrow(PlacesUnavailableError);
  });

  it("asks only for the shop kinds we show, around the centre", () => {
    expect(overpassQuery({ lat: 45.47, lon: 9.19 })).toBe(
      '[out:json][timeout:20];nwr["shop"~"^(supermarket|convenience)$"](around:5800,45.47000,9.19000);out center tags qt;',
    );
  });
});

describe("Nominatim answers (unit)", () => {
  it("labels places with their town and province, without twins or broken rows", () => {
    expect(parseNominatim(fixture("nominatim-borgo.json"))).toEqual({
      places: [
        { label: "Borgo Finto, Milano", position: { lat: 45.4712, lon: 9.1874 } },
        { label: "Borgo Finto, Asti", position: { lat: 44.6, lon: 8.27 } },
      ],
      precise: false,
    });
    expect(parseNominatim(fixture("nominatim-cap.json"))).toEqual({
      places: [{ label: "20121, Borgo Finto, Milano", position: { lat: 45.4716, lon: 9.1889 } }],
      precise: false,
    });
    expect(parseNominatim([])).toEqual({ places: [], precise: false });
    expect(() => parseNominatim({ error: "x" })).toThrow(PlacesUnavailableError);
  });

  it("names a house by its street and number, and marks streets and houses as precise", () => {
    expect(parseNominatim(fixture("nominatim-address.json"))).toEqual({
      places: [
        { label: "Via Finta 12, Borgo Finto, Milano", position: { lat: 45.47091, lon: 9.18699 } },
        { label: "Via Finta, Borgo Finto, Milano", position: { lat: 45.4711, lon: 9.1871 } },
      ],
      precise: true,
    });
  });

  it("sends a CAP as a structured search and words as free text, in Italy", () => {
    const cap = nominatimUrl("https://nominatim.openstreetmap.org/search", " 20121 ");
    expect(cap.searchParams.get("postalcode")).toBe("20121");
    expect(cap.searchParams.get("q")).toBeNull();
    const words = nominatimUrl("https://nominatim.openstreetmap.org/search", "Borgo   Finto");
    expect(Object.fromEntries(words.searchParams)).toEqual({
      q: "Borgo Finto",
      countrycodes: "it",
      format: "jsonv2",
      addressdetails: "1",
      limit: "5",
      "accept-language": "it",
    });
  });
});

// ---------------------------------------------------------------------------
// Client (unit, fake transport)
// ---------------------------------------------------------------------------

type Route = { status: number; text?: string; contentType?: string };
const resolver: Resolver = async () => [{ address: "93.184.215.14", family: 4 }];
function fakeNetwork(route: (url: URL) => Route) {
  const requests: { url: URL; headers: Record<string, string> }[] = [];
  const transport: Transport = async ({ url, headers }) => {
    requests.push({ url, headers });
    const r = route(url);
    const body = Buffer.from(r.text ?? "");
    return {
      status: r.status,
      headers: { "content-type": r.contentType ?? "application/json" },
      body: (async function* () {
        yield body;
      })(),
      dispose: () => {},
    };
  };
  return { requests, transport };
}

/** The fixtures by host and query: Overpass for shops, Nominatim for places. */
const fixtureRoute = (url: URL): Route => {
  if (url.pathname === "/api/interpreter") return { status: 200, text: fixtureText("overpass-borgo.json") };
  if (url.pathname === "/search") {
    if (url.searchParams.get("postalcode") === "20121") return { status: 200, text: fixtureText("nominatim-cap.json") };
    if (url.searchParams.get("q")?.toLowerCase() === "borgo finto") return { status: 200, text: fixtureText("nominatim-borgo.json") };
    if (url.searchParams.get("q")?.toLowerCase() === "via finta 12, borgo finto") return { status: 200, text: fixtureText("nominatim-address.json") };
    return { status: 200, text: "[]" };
  }
  return { status: 404 };
};

describe("OsmClient (unit)", () => {
  it("asks for the widest radius plus the cell's half diagonal, and keys the cache by what it asked", () => {
    expect(OVERPASS_RADIUS_M).toBe(5_800);
    expect(shopsKey("45.47,9.19")).toBe("overpass:v2-supermarket.convenience-5800:45.47,9.19");
  });

  it("tries the next Overpass endpoint when one answers with an error page", async () => {
    const net = fakeNetwork((url) =>
      url.hostname === "uno.example" ? { status: 200, text: "<html>runtime error</html>", contentType: "text/html" } : fixtureRoute(url),
    );
    const client = new OsmClient({
      fetcher: new SafeFetcher({ userAgent: placesUserAgent(ORIGIN), resolver, transport: net.transport }),
      overpassUrls: ["https://uno.example/api/interpreter", "https://due.example/api/interpreter"],
      nominatimUrl: "https://nominatim.example/search",
    });
    const shops = await client.shopsAround(areaCell(HERE));
    expect(shops).toHaveLength(6);
    expect(net.requests.map((r) => r.url.hostname)).toEqual(["uno.example", "due.example"]);
    // The services see the app's name and the cell's centre, never the position.
    expect(net.requests[1]!.headers["user-agent"]).toBe(`BohFame/0.4 (+${ORIGIN}; ricettario privato: cerca i negozi vicini su richiesta di chi lo usa)`);
    const data = net.requests[1]!.url.searchParams.get("data")!;
    expect(data).toContain("45.47000,9.19000");
    expect(data).not.toContain("45.4712");
  });

  it("gives up with PlacesUnavailableError when every endpoint fails", async () => {
    const net = fakeNetwork(() => ({ status: 429 }));
    const client = new OsmClient({
      fetcher: new SafeFetcher({ userAgent: "t", resolver, transport: net.transport }),
      overpassUrls: ["https://uno.example/api/interpreter"],
      nominatimUrl: "https://nominatim.example/search",
    });
    await expect(client.shopsAround(areaCell(HERE))).rejects.toMatchObject({ reason: "overpass_http_429" });
    await expect(client.geocode("Borgo Finto")).rejects.toMatchObject({ reason: "nominatim_http_429" });
  });

  it("sends at most one Nominatim request per second", async () => {
    let clock = 1_000_000;
    const waits: number[] = [];
    const net = fakeNetwork(fixtureRoute);
    const client = new OsmClient({
      fetcher: new SafeFetcher({ userAgent: "t", resolver, transport: net.transport }),
      overpassUrls: ["https://uno.example/api/interpreter"],
      nominatimUrl: "https://nominatim.example/search",
      nowMs: () => clock,
      sleep: async (ms) => {
        waits.push(ms);
        clock += ms;
      },
    });
    await Promise.all([client.geocode("Borgo Finto"), client.geocode("20121"), client.geocode("Altro")]);
    expect(waits).toEqual([NOMINATIM_MIN_INTERVAL_MS, NOMINATIM_MIN_INTERVAL_MS]);
    expect(net.requests).toHaveLength(3);
  });

  it("answers «busy» instead of queueing a Nominatim request for more than a few seconds", async () => {
    const clock = 1_000_000;
    const net = fakeNetwork(fixtureRoute);
    const client = new OsmClient({
      fetcher: new SafeFetcher({ userAgent: "t", resolver, transport: net.transport }),
      overpassUrls: ["https://uno.example/api/interpreter"],
      nominatimUrl: "https://nominatim.example/search",
      nowMs: () => clock,
      sleep: () => new Promise(() => {}),
    });
    const fits = Math.floor(NOMINATIM_MAX_WAIT_MS / NOMINATIM_MIN_INTERVAL_MS) + 1;
    for (let i = 0; i < fits; i++) void client.geocode(`Posto ${i}`);
    await expect(client.geocode("Uno di troppo")).rejects.toMatchObject({ reason: "nominatim_busy" });
  });

  it("sends at most two Overpass queries at once, and refuses a long queue", async () => {
    let inFlight = 0;
    let most = 0;
    const gates: (() => void)[] = [];
    const transport: Transport = async ({ url }) => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise<void>((r) => gates.push(r));
      inFlight--;
      const body = Buffer.from(fixtureRoute(url).text ?? "");
      return {
        status: 200,
        headers: { "content-type": "application/json" },
        body: (async function* () {
          yield body;
        })(),
        dispose: () => {},
      };
    };
    const client = new OsmClient({
      fetcher: new SafeFetcher({ userAgent: "t", resolver, transport }),
      overpassUrls: ["https://uno.example/api/interpreter"],
      nominatimUrl: "https://nominatim.example/search",
    });
    const cells = Array.from({ length: OVERPASS_MAX_PARALLEL + OVERPASS_MAX_WAITING }, (_, i) => areaCell({ lat: 45 + i / 10, lon: 9 }));
    const all = cells.map((cell) => client.shopsAround(cell));
    await expect(client.shopsAround(areaCell({ lat: 44, lon: 9 }))).rejects.toMatchObject({ reason: "overpass_busy" });
    // Let them through one by one: never more than two on the wire.
    while (gates.length || inFlight) {
      await new Promise((r) => setTimeout(r, 1));
      gates.shift()?.();
    }
    expect((await Promise.all(all)).every((shops) => shops.length === 6)).toBe(true);
    expect(most).toBe(OVERPASS_MAX_PARALLEL);
  });
});

// ---------------------------------------------------------------------------
// API (integration, real Postgres, fake OpenStreetMap)
// ---------------------------------------------------------------------------

const INGEST_TOKEN = `${"t".repeat(20)}-places-token-0123456789`;

describe("nearby stores API", () => {
  let ctx: Awaited<ReturnType<typeof createTestContext>>;
  let route: (url: URL) => Route = fixtureRoute;
  let clock = new Date();
  const net = fakeNetwork((url) => route(url));
  const overpassCalls = () => net.requests.filter((r) => r.url.pathname === "/api/interpreter").length;
  const nominatimCalls = () => net.requests.filter((r) => r.url.pathname === "/search").length;

  beforeAll(async () => {
    ctx = await createTestContext({
      now: () => clock,
      places: { resolver, transport: net.transport, sleep: async () => {} },
      env: { OSM_OVERPASS_URLS: "https://overpass.example/api/interpreter", OSM_NOMINATIM_URL: "https://nominatim.example/search", INGEST_TOKEN },
    });
  });
  afterAll(async () => {
    await ctx?.dispose();
  });
  beforeEach(async () => {
    route = fixtureRoute;
    clock = new Date();
    net.requests.length = 0;
    await ctx.db.delete(s.placeCache);
  });

  const search = (c: Client, body: unknown) => c.req("POST", "/nearby-stores/search", body);
  const choose = (c: Client, osmId: string) => c.req("POST", "/nearby-stores/choose", { osmId });

  it("is for accounts only", async () => {
    const visitor = new Client(ctx.app);
    expect((await search(visitor, { position: HERE })).status).toBe(401);
    const guest = new Client(ctx.app);
    await guest.guest();
    expect((await search(guest, { position: HERE })).status).toBe(403);
    expect((await choose(guest, "node/9000000001")).status).toBe(403);
    expect(net.requests).toHaveLength(0);
  });

  it("lists the shops within the radius, nearest first, with the OpenStreetMap credit", async () => {
    const me = await ctx.account();
    const res = await search(me, { position: HERE, radiusKm: 1 });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const body = res.json as NearbyResult;
    expect(body.origin).toEqual({ kind: "position", label: null });
    expect(body.items.map((x) => [x.name, x.distanceMeters])).toEqual([
      ["Esselunga", expect.any(Number)],
      ["Alimentari", expect.any(Number)],
      ["Conad City", expect.any(Number)],
    ]);
    expect(body.items[0]!.distanceMeters).toBeGreaterThan(80);
    expect(body.items[0]!.distanceMeters).toBeLessThan(120);
    expect(body.items.every((x) => x.distanceMeters <= 1000 && x.contextId === null)).toBe(true);
    expect(body.attribution).toEqual({ text: "© OpenStreetMap contributors", url: "https://www.openstreetmap.org/copyright", licence: "ODbL" });
    expect(body.truncated).toBe(false);

    const wide = (await search(me, { position: HERE, radiusKm: 5 })).json as NearbyResult;
    expect(wide.items.map((x) => x.name)).toEqual(["Esselunga", "Alimentari", "Conad City", "Supermercato Pinco", "Lidl"]);
  });

  it("says which shops have prices: those of a chain whose list we have", async () => {
    const me = await ctx.account();
    const priced = async () => ((await search(me, { position: HERE, radiusKm: 5 })).json as NearbyResult).items.filter((x) => x.hasPrices).map((x) => x.name);
    expect(await priced()).toEqual([]);
    const day = (after: number) => new Date(clock.getTime() + after * DAY).toISOString().slice(0, 10);
    const send = async (product: object) => {
      const sent = await ctx.app.request("/api/v1/ingest/chains/prices", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${INGEST_TOKEN}` },
        body: JSON.stringify({ chain: "Lidl", readId: "r1", readDay: day(0), products: [{ brand: null, packageQuantity: { value: "500", unit: "g" }, priceCents: 100, ...product }] }),
      });
      expect(await sent.json()).toMatchObject({ stored: 1 });
    };
    // A list with nothing to buy is no list: a product still in doubt, an offer already over.
    await send({ externalId: "farina", name: "Farina 00 della nonna", brand: "Marca Prova" });
    expect(await priced()).toEqual([]);
    await send({ externalId: "spaghetti", name: "Spaghetti 500 g", priceCents: null, offer: { priceCents: 70, until: day(1) } });
    const before = clock;
    clock = new Date(clock.getTime() + 3 * DAY);
    expect(await priced()).toEqual([]);
    clock = before;
    await send({ externalId: "spaghetti", name: "Spaghetti 500 g" });
    expect(await priced()).toEqual(["Lidl"]);
  });

  it("asks OpenStreetMap once per area and keeps the answer for days, never the position", async () => {
    const me = await ctx.account();
    await search(me, { position: HERE, radiusKm: 1 });
    await search(me, { position: { lat: 45.4688, lon: 9.1912 }, radiusKm: 5 });
    await search(await ctx.account(), { position: HERE, radiusKm: 2 });
    expect(overpassCalls()).toBe(1);

    const rows = await ctx.db.select().from(s.placeCache);
    expect(rows.map((r) => r.key)).toEqual([shopsKey("45.47,9.19")]);
    const stored = JSON.stringify(rows);
    expect(stored).not.toContain("45.4712");
    expect(stored).not.toContain("9.1874");
    expect(rows[0]!.expiresAt.getTime() - rows[0]!.fetchedAt.getTime()).toBe(PLACE_CACHE_TTL.overpassDays * DAY);

    // A week later the area is read again.
    clock = new Date(clock.getTime() + (PLACE_CACHE_TTL.overpassDays * DAY + 60_000));
    await search(me, { position: HERE, radiusKm: 1 });
    expect(overpassCalls()).toBe(2);
  });

  it("finds a typed place or CAP once, and offers the other places it could be", async () => {
    const me = await ctx.account();
    const res = await search(me, { place: "Borgo Finto", radiusKm: 2 });
    expect(res.status).toBe(200);
    const body = res.json as NearbyResult;
    expect(body.origin).toEqual({ kind: "place", label: "Borgo Finto, Milano" });
    expect(body.alternatives).toEqual([{ label: "Borgo Finto, Asti", position: { lat: 44.6, lon: 8.27 } }]);
    expect(body.items[0]!.name).toBe("Esselunga");

    // Case, spaces and punctuation do not make a new request.
    await search(me, { place: "  borgo   FINTO, ", radiusKm: 1 });
    expect(nominatimCalls()).toBe(1);
    const [row] = await ctx.db.select().from(s.placeCache).where(eq(s.placeCache.key, placeKey("Borgo Finto")));
    expect(row!.kind).toBe("nominatim");
    // The key is a hash: the cache does not list what people typed.
    expect(row!.key).not.toMatch(/borgo/i);

    // An alternative comes back with its name.
    const other = (await search(me, { position: body.alternatives[0]!.position, label: body.alternatives[0]!.label })).json as NearbyResult;
    expect(other.origin).toEqual({ kind: "place", label: "Borgo Finto, Asti" });

    const cap = (await search(me, { place: "20121" })).json as NearbyResult;
    expect(cap.origin.label).toBe("20121, Borgo Finto, Milano");
  });

  it("keeps a typed street or house out of the database, in memory for a day", async () => {
    const me = await ctx.account();
    const res = await search(me, { place: "Via Finta 12, Borgo Finto" });
    expect(res.status).toBe(200);
    expect((res.json as NearbyResult).origin.label).toBe("Via Finta 12, Borgo Finto, Milano");
    await search(me, { place: "via finta 12 borgo finto" });
    expect(nominatimCalls()).toBe(1);
    const rows = await ctx.db.select().from(s.placeCache);
    // Only the shops of the area's cell; nothing about the address.
    expect(rows.map((r) => r.kind)).toEqual(["overpass"]);
    expect(JSON.stringify(rows)).not.toContain("45.47091");
  });

  it("keeps when an area was read to the day, not the hour of the search", async () => {
    const me = await ctx.account();
    clock = new Date("2026-12-18T17:42:13Z");
    const body = (await search(me, { position: HERE })).json as NearbyResult;
    expect(body.dataFetchedAt).toBe("2026-12-18T00:00:00.000Z");
    const [row] = await ctx.db.select().from(s.placeCache);
    expect(row!.fetchedAt.toISOString()).toBe("2026-12-18T00:00:00.000Z");
  });

  it("asks once when several people search the same area at the same moment", async () => {
    const people = await Promise.all([ctx.account(), ctx.account(), ctx.account()]);
    const answers = await Promise.all(people.map((p) => search(p, { position: HERE })));
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
    expect(overpassCalls()).toBe(1);
  });

  it("limits how often one person searches", async () => {
    const me = await ctx.account();
    for (let i = 0; i < 20; i++) expect((await search(me, { position: HERE })).status).toBe(200);
    expect((await search(me, { position: HERE })).status).toBe(429);
  });

  it("says when a place does not exist, and remembers that for a day only", async () => {
    const me = await ctx.account();
    const res = await search(me, { place: "Nessunposto" });
    expect(res.status).toBe(422);
    expect(res.json.error.fieldErrors.place).toEqual(["Posto non trovato"]);
    await search(me, { place: "Nessunposto" });
    expect(nominatimCalls()).toBe(1);
    const [row] = await ctx.db.select().from(s.placeCache).where(eq(s.placeCache.key, placeKey("Nessunposto")));
    expect(row!.expiresAt.getTime() - row!.fetchedAt.getTime()).toBe(PLACE_CACHE_TTL.nominatimEmptyDays * DAY);
  });

  it("validates the request", async () => {
    const me = await ctx.account();
    expect((await search(me, { position: HERE, place: "Borgo Finto" })).status).toBe(422);
    expect((await search(me, {})).status).toBe(422);
    expect((await search(me, { position: HERE, radiusKm: 3 })).status).toBe(422);
    expect((await search(me, { position: { lat: 91, lon: 9 } })).status).toBe(422);
    expect((await search(me, { place: "Borgo", label: "x" })).status).toBe(422);
    expect((await choose(me, "shop/1")).status).toBe(422);
    expect(net.requests).toHaveLength(0);
  });

  it("answers 503 when OpenStreetMap is down, and uses an expired answer if it has one", async () => {
    const me = await ctx.account();
    route = () => ({ status: 504 });
    const down = await search(me, { position: HERE });
    expect(down.status).toBe(503);
    expect(down.json.error.code).toBe("DEPENDENCY_UNAVAILABLE");
    expect(await ctx.db.select().from(s.placeCache)).toHaveLength(0);

    route = fixtureRoute;
    await search(me, { position: HERE });
    clock = new Date(clock.getTime() + 8 * DAY);
    route = () => ({ status: 200, text: fixtureText("overpass-remark.json") });
    const stale = await search(me, { position: HERE });
    expect(stale.status).toBe(200);
    expect((stale.json as NearbyResult).items.length).toBeGreaterThan(0);
    // A partial answer never replaces the cached one.
    const [row] = await ctx.db.select().from(s.placeCache);
    expect(((row!.payload as unknown[]) ?? []).length).toBe(6);
  });

  it("chooses a shop: a private store of yours, the same one if you choose it again", async () => {
    const me = await ctx.account();
    await search(me, { position: HERE });
    const first = await choose(me, "node/9000000001");
    expect(first.status).toBe(201);
    const store = first.json as SalesContext;
    expect(store).toMatchObject({
      storeName: "Esselunga",
      retailerName: "Esselunga",
      address: "Via Finta 1",
      city: "Borgo Finto",
      postalCode: "20121",
      osmId: "node/9000000001",
      scope: "private",
      dataMode: "manual",
      channel: "physical",
      fulfillment: "in_store",
      coverage: { pricedProducts: 0, lastObservedAt: null },
    });
    const again = await choose(me, "node/9000000001");
    expect(again.status).toBe(200);
    expect(again.json.id).toBe(store.id);

    // It is in your list of stores, and the search marks it as yours.
    const list = await me.req("GET", "/sales-contexts");
    expect(list.json.items.map((x: SalesContext) => x.id)).toContain(store.id);
    const found = (await search(me, { position: HERE })).json as NearbyResult;
    expect(found.items.find((x) => x.osmId === "node/9000000001")!.contextId).toBe(store.id);

    // Where it is stays with the shop; one chosen before we kept it gets it from the next search.
    const where = async () => (await ctx.db.select({ lat: s.stores.latitude, lon: s.stores.longitude }).from(s.stores).where(eq(s.stores.osmId, "node/9000000001")))[0]!;
    const position = await where();
    expect(position.lat).toBeTypeOf("number");
    await ctx.db.update(s.stores).set({ latitude: null, longitude: null }).where(eq(s.stores.osmId, "node/9000000001"));
    await search(me, { position: HERE });
    expect(await where()).toEqual(position);

    // Somebody else choosing the same shop gets their own store on the same physical shop.
    const friend = await ctx.account();
    expect((await friend.req("GET", "/sales-contexts")).json.items.map((x: SalesContext) => x.id)).not.toContain(store.id);
    expect((await friend.req("GET", `/sales-contexts/${store.id}`)).status).toBe(404);
    const theirs = (await choose(friend, "node/9000000001")).json as SalesContext;
    expect(theirs.id).not.toBe(store.id);
    expect(theirs.storeId).toBe(store.storeId);
    const [{ n }] = (await ctx.db.execute(sql`select count(*)::int as n from stores where osm_id = 'node/9000000001'`)) as unknown as [{ n: number }];
    expect(n).toBe(1);
    const friendSearch = (await search(friend, { position: HERE })).json as NearbyResult;
    expect(friendSearch.items.find((x) => x.osmId === "node/9000000001")!.contextId).toBe(theirs.id);
  });

  it("takes manual prices on a chosen shop, never automatic ones", async () => {
    const me = await ctx.account();
    await search(me, { position: HERE });
    const store = (await choose(me, "node/9000000002")).json as SalesContext;
    const [ing] = await ctx.db.select({ id: s.ingredients.id }).from(s.ingredients).where(eq(s.ingredients.key, "zucchero"));
    const price = await me.req("POST", "/price-observations/manual", {
      contextId: store.id,
      newProduct: { ingredientId: ing!.id, name: "Zucchero finto", packageQuantity: { value: "1", unit: "kg" } },
      priceCents: 129,
      observedOn: new Date().toISOString().slice(0, 10),
    });
    expect(price.status).toBe(201);
    expect(price.json.context.coverage.pricedProducts).toBe(1);
    expect(price.json.product.observation.sourceType).toBe("manual");
  });

  it("makes one store when the same person chooses twice at once", async () => {
    const me = await ctx.account();
    await search(me, { position: HERE });
    const both = await Promise.all([choose(me, "node/9000000001"), choose(me, "node/9000000001")]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(both[0]!.json.id).toBe(both[1]!.json.id);
  });

  it("counts chosen and hand-written stores together against the cap", async () => {
    const me = await ctx.account();
    const { principalId } = (await me.req("GET", "/me")).json as { principalId: string };
    await search(me, { position: HERE });
    expect((await choose(me, "node/9000000001")).status).toBe(201);
    // Fill up to the cap with stores written by hand (inserted directly: the route is tested elsewhere).
    const [manual] = await ctx.db.select({ id: s.priceProviders.id }).from(s.priceProviders).where(eq(s.priceProviders.key, "manual"));
    for (let i = 1; i < MAX_PRIVATE_STORES; i++) {
      const [store] = await ctx.db.insert(s.stores).values({ name: `Negozio ${i}`, ownerPrincipalId: principalId }).returning({ id: s.stores.id });
      await ctx.db.insert(s.salesContexts).values({
        providerId: manual!.id,
        storeId: store!.id,
        channel: "physical",
        fulfillment: "in_store",
        scope: "private",
        ownerPrincipalId: principalId,
        dataMode: "manual",
      });
    }
    const byHand = await me.req("POST", "/sales-contexts/manual", { storeName: "Uno di troppo", city: null, postalCode: null, channel: "physical", fulfillment: "in_store" });
    expect(byHand.status).toBe(409);
    expect(byHand.json.error.code).toBe("LIMIT_REACHED");
    const nearby = await choose(me, "node/9000000002");
    expect(nearby.status).toBe(409);
    // One already chosen is still yours.
    expect((await choose(me, "node/9000000001")).status).toBe(200);
  });

  it("refuses a shop it never listed", async () => {
    const me = await ctx.account();
    const res = await choose(me, "node/123");
    expect(res.status).toBe(404);
    expect(res.json.error.message).toContain("cerca di nuovo");
  });

  it("forgets old answers in the daily cleanup", async () => {
    const me = await ctx.account();
    await search(me, { position: HERE });
    const later = new Date(clock.getTime() + (PLACE_CACHE_TTL.overpassDays + 31) * DAY);
    const counts = await runRetention(ctx.db, ctx.config, later);
    expect(counts.placeCache).toBe(1);
    expect(await ctx.db.select().from(s.placeCache)).toHaveLength(0);
  });

  it("puts the chosen stores in the data export", async () => {
    const me = await ctx.account();
    await search(me, { position: HERE });
    const store = (await choose(me, "node/9000000001")).json as SalesContext;
    const exported = await me.req("GET", "/me/export");
    expect(exported.json.stores.map((x: SalesContext) => x.id)).toEqual([store.id]);
  });
});

describe("nearby stores over the app's hourly budget", () => {
  it("answers 503 without asking, or the expired answer it has", async () => {
    const net = fakeNetwork(fixtureRoute);
    let clock = new Date();
    const budget = { ...UPSTREAM_BUDGET, overpass: { ...UPSTREAM_BUDGET.overpass, limit: 1 } };
    const ctx = await createTestContext({
      now: () => clock,
      places: { resolver, transport: net.transport, sleep: async () => {}, budget },
      env: { OSM_OVERPASS_URLS: "https://overpass.example/api/interpreter", OSM_NOMINATIM_URL: "https://nominatim.example/search" },
    });
    try {
      await ctx.db.delete(s.placeCache);
      const me = await ctx.account();
      expect((await search0(me, HERE)).status).toBe(200);
      // Eight days later: this hour's one request goes to a new area…
      clock = new Date(clock.getTime() + 8 * DAY);
      expect((await search0(me, { lat: 44.6, lon: 8.27 })).status).toBe(200);
      expect(net.requests).toHaveLength(2);
      // …so a third area answers 503 without asking anybody,
      expect((await search0(me, { lat: 44.1, lon: 8.1 })).status).toBe(503);
      // and the first, expired, still shows its old answer.
      const stale = await search0(me, HERE);
      expect(stale.status).toBe(200);
      expect((stale.json as NearbyResult).items.length).toBeGreaterThan(0);
      expect(net.requests).toHaveLength(2);
    } finally {
      await ctx.dispose();
    }
  });
});

const search0 = (c: Client, position: { lat: number; lon: number }) => c.req("POST", "/nearby-stores/search", { position, radiusKm: 1 });

describe("nearby stores switched off", () => {
  it("answers 503 without asking anybody", async () => {
    const net = fakeNetwork(fixtureRoute);
    const ctx = await createTestContext({ env: { OSM_PLACES_ENABLED: "false" }, places: { resolver, transport: net.transport } });
    try {
      const me = await ctx.account();
      const res = await me.req("POST", "/nearby-stores/search", { position: HERE });
      expect(res.status).toBe(503);
      expect(net.requests).toHaveLength(0);
    } finally {
      await ctx.dispose();
    }
  });
});
