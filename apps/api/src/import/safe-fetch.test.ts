import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { isPublicAddress, type Resolver, SafeFetcher, SafeFetchError, type Transport, type TransportResponse } from "./safe-fetch.ts";

const HOSTS = ["ricette.example.it", "www.example.it"];
const LIMITS = { allowedHosts: HOSTS, maxBytes: 1024, timeoutMs: 1_000 };
const PUBLIC = "93.184.215.14";

type Route = { status: number; headers?: Record<string, string>; body?: string | Buffer };

function fakeNet(routes: Record<string, Route>, dns: Record<string, string[]> = {}) {
  const calls: string[] = [];
  const resolver: Resolver = async (host) => (dns[host] ?? [PUBLIC]).map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  const transport: Transport = async ({ url, address }) => {
    calls.push(`${url.href}@${address.address}`);
    const r = routes[url.href] ?? { status: 404 };
    const body = typeof r.body === "string" ? Buffer.from(r.body) : (r.body ?? Buffer.alloc(0));
    const res: TransportResponse = {
      status: r.status,
      headers: { "content-type": "text/html; charset=utf-8", ...r.headers },
      body: (async function* () {
        for (let i = 0; i < body.length; i += 256) yield body.subarray(i, i + 256);
      })(),
      dispose: () => {},
    };
    return res;
  };
  return { calls, fetcher: new SafeFetcher({ userAgent: "test", resolver, transport }) };
}

async function reason(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "ok";
  } catch (err) {
    if (err instanceof SafeFetchError) return err.reason;
    throw err;
  }
}

describe("address classification", () => {
  it.each([
    ["127.0.0.1", false],
    ["10.1.2.3", false],
    ["172.20.0.1", false],
    ["192.168.1.1", false],
    ["169.254.169.254", false],
    ["100.64.0.1", false],
    ["0.0.0.0", false],
    ["224.0.0.1", false],
    ["255.255.255.255", false],
    ["::1", false],
    ["::", false],
    ["fc00::1", false],
    ["fd12:3456::1", false],
    ["fe80::1", false],
    ["ff02::1", false],
    ["::ffff:127.0.0.1", false],
    ["::ffff:7f00:1", false],
    ["64:ff9b::a00:1", false],
    ["2002:7f00:1::", false],
    ["2001:db8::1", false],
    ["93.184.215.14", true],
    ["8.8.8.8", true],
    ["2a00:1450:4002:80a::200e", true],
    ["not-an-ip", false],
  ])("%s public=%s", (ip, expected) => {
    expect(isPublicAddress(ip)).toBe(expected);
  });
});

describe("safe fetch (AC-48)", () => {
  it("fetches an allowed https page from a public address", async () => {
    const { fetcher, calls } = fakeNet({ "https://ricette.example.it/a.html": { status: 200, body: "<html>ok</html>" } });
    const res = await fetcher.fetch("https://ricette.example.it/a.html", LIMITS);
    expect(res.status).toBe(200);
    expect(res.body).toBe("<html>ok</html>");
    expect(calls).toEqual([`https://ricette.example.it/a.html@${PUBLIC}`]);
  });

  it.each([
    ["http://ricette.example.it/a.html", "scheme"],
    ["ftp://ricette.example.it/a", "scheme"],
    ["https://user:pw@ricette.example.it/a", "credentials"],
    ["https://ricette.example.it:8443/a", "port"],
    ["https://127.0.0.1/a", "ip_literal"],
    ["https://[::1]/a", "ip_literal"],
    ["https://0x7f.1/a", "ip_literal"],
    ["https://evil.example.com/a", "host_not_allowed"],
    ["https://ricette.example.it.evil.com/a", "host_not_allowed"],
    ["non è un link", "invalid_url"],
  ])("refuses %s before any network call (%s)", async (url, why) => {
    const { fetcher, calls } = fakeNet({});
    expect(await reason(fetcher.fetch(url, LIMITS))).toBe(why);
    expect(calls).toEqual([]);
  });

  it("refuses a host whose DNS answers with a private address, even mixed with public ones", async () => {
    const { fetcher, calls } = fakeNet({}, { "ricette.example.it": [PUBLIC, "10.0.0.7"] });
    expect(await reason(fetcher.fetch("https://ricette.example.it/a.html", LIMITS))).toBe("private_address");
    const v6 = fakeNet({}, { "ricette.example.it": ["::ffff:169.254.169.254"] });
    expect(await reason(v6.fetcher.fetch("https://ricette.example.it/a.html", LIMITS))).toBe("private_address");
    expect(calls).toEqual([]);
  });

  it("re-validates every redirect: private DNS on the next hop is blocked", async () => {
    const { fetcher, calls } = fakeNet(
      { "https://ricette.example.it/a.html": { status: 302, headers: { location: "https://www.example.it/b.html" } } },
      { "www.example.it": ["192.168.0.10"] },
    );
    expect(await reason(fetcher.fetch("https://ricette.example.it/a.html", LIMITS))).toBe("private_address");
    expect(calls).toHaveLength(1);
  });

  it("blocks redirects to other hosts, to IP literals and to http", async () => {
    for (const location of ["https://evil.example.com/x", "https://169.254.169.254/latest/meta-data", "http://ricette.example.it/x", "/../../x@127.0.0.1"]) {
      const { fetcher } = fakeNet({ "https://ricette.example.it/a.html": { status: 301, headers: { location } } });
      const r = await reason(fetcher.fetch("https://ricette.example.it/a.html", LIMITS));
      if (location.startsWith("/")) expect(r).toBe("ok"); // same-host relative path is fine (404 answer)
      else expect(["host_not_allowed", "ip_literal", "scheme"]).toContain(r);
    }
  });

  it("follows at most 3 redirects", async () => {
    const hop = (n: number): Route => ({ status: 302, headers: { location: `https://ricette.example.it/${n + 1}` } });
    const { fetcher, calls } = fakeNet({
      "https://ricette.example.it/0": hop(0),
      "https://ricette.example.it/1": hop(1),
      "https://ricette.example.it/2": hop(2),
      "https://ricette.example.it/3": hop(3),
      "https://ricette.example.it/4": { status: 200, body: "x" },
    });
    expect(await reason(fetcher.fetch("https://ricette.example.it/0", LIMITS))).toBe("redirect_limit");
    expect(calls).toHaveLength(4);
    const ok = fakeNet({ "https://ricette.example.it/1": hop(1), "https://ricette.example.it/2": hop(2), "https://ricette.example.it/3": hop(3), "https://ricette.example.it/4": { status: 200, body: "x" } });
    expect((await ok.fetcher.fetch("https://ricette.example.it/1", LIMITS)).url.href).toBe("https://ricette.example.it/4");
  });

  it("stops oversize bodies, declared or not, also after decompression", async () => {
    const big = "x".repeat(5000);
    const declared = fakeNet({ "https://ricette.example.it/a": { status: 200, headers: { "content-length": "5000" }, body: big } });
    expect(await reason(declared.fetcher.fetch("https://ricette.example.it/a", LIMITS))).toBe("too_large");
    const chunked = fakeNet({ "https://ricette.example.it/a": { status: 200, body: big } });
    expect(await reason(chunked.fetcher.fetch("https://ricette.example.it/a", LIMITS))).toBe("too_large");
    const bomb = fakeNet({ "https://ricette.example.it/a": { status: 200, headers: { "content-encoding": "gzip" }, body: gzipSync(Buffer.from(big)) } });
    expect(await reason(bomb.fetcher.fetch("https://ricette.example.it/a", LIMITS))).toBe("too_large");
    const small = fakeNet({ "https://ricette.example.it/a": { status: 200, headers: { "content-encoding": "gzip" }, body: gzipSync(Buffer.from("ciao")) } });
    expect((await small.fetcher.fetch("https://ricette.example.it/a", LIMITS)).body).toBe("ciao");
  });

  it.each([
    ["gzip", gzipSync],
    ["deflate", deflateSync],
    ["br", brotliCompressSync],
    ["identity", (b: Buffer) => b],
  ] as const)("an answer broken or stalled halfway is a failure to retry, not an error of the process (%s)", async (encoding, compress) => {
    const body = compress(Buffer.from("ricetta ".repeat(100)));
    const cut = (then: (signal: AbortSignal) => Promise<never>): Transport => async ({ signal }) => ({
      status: 200,
      headers: { "content-type": "text/html", "content-encoding": encoding },
      body: (async function* () {
        yield body.subarray(0, 12);
        await then(signal);
      })(),
      dispose: () => {},
    });
    const read = (transport: Transport) => reason(new SafeFetcher({ userAgent: "t", resolver: async () => [{ address: PUBLIC, family: 4 }], transport }).fetch("https://ricette.example.it/a", { ...LIMITS, timeoutMs: 50 }));
    expect(await read(cut(() => Promise.reject(new Error("ECONNRESET"))))).toBe("network");
    expect(await read(cut((signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))))))).toBe("timeout");
  });

  it("keeps only the beginning of a body too long, when asked", async () => {
    for (const [encoding, body] of [["identity", Buffer.from("x".repeat(5000))], ["gzip", gzipSync("x".repeat(5000))]] as const) {
      const { fetcher } = fakeNet({ "https://ricette.example.it/a": { status: 200, headers: { "content-encoding": encoding, "content-length": String(body.length) }, body } });
      expect((await fetcher.fetch("https://ricette.example.it/a", { ...LIMITS, cut: true })).body).toBe("x".repeat(1024));
    }
  });

  it("reads the letters as the header says, else as the page says of itself", async () => {
    const latin = (html: string) => Buffer.from(html, "latin1");
    for (const [type, body] of [
      ["text/html; charset=iso-8859-1", latin("<p>caffè")],
      ["text/html", latin('<meta charset="ISO-8859-1"><p>caffè')],
      ["text/html", latin('<meta http-equiv="Content-Type" content="text/html; charset=windows-1252"><p>caffè')],
      ["text/html", Buffer.from('<meta charset="utf-16"><p>caffè')],
      ["text/html; charset=utf-8", Buffer.from('<meta charset="iso-8859-1"><p>caffè')],
      ["text/html", Buffer.from("\ufeff<p>caffè", "utf16le")],
      ["text/html", Buffer.from("<p>caffè")],
    ] as const) {
      const { fetcher } = fakeNet({ "https://ricette.example.it/a": { status: 200, headers: { "content-type": type }, body } });
      expect((await fetcher.fetch("https://ricette.example.it/a", LIMITS)).body).toMatch(/<p>caffè$/);
    }
  });

  it("accepts only HTML and JSON(-LD) content types", async () => {
    for (const [type, expected] of [
      ["image/png", "content_type"],
      ["application/octet-stream", "content_type"],
      ["text/html; charset=utf-8", "ok"],
      ["application/ld+json", "ok"],
    ] as const) {
      const { fetcher } = fakeNet({ "https://ricette.example.it/a": { status: 200, headers: { "content-type": type }, body: "{}" } });
      expect(await reason(fetcher.fetch("https://ricette.example.it/a", LIMITS))).toBe(expected);
    }
  });

  it("returns error statuses without reading the body", async () => {
    const { fetcher } = fakeNet({ "https://ricette.example.it/a": { status: 429, headers: { "retry-after": "120" }, body: "slow down" } });
    const res = await fetcher.fetch("https://ricette.example.it/a", LIMITS);
    expect(res).toMatchObject({ status: 429, body: "", retryAfterSeconds: 120 });
  });

  it("reads the body of a refusal only when asked, with the same limits", async () => {
    const { fetcher } = fakeNet({
      "https://ricette.example.it/a": { status: 404, headers: { "content-type": "application/json" }, body: '{"id":"x"}' },
      "https://ricette.example.it/big": { status: 404, headers: { "content-type": "application/json" }, body: "x".repeat(2048) },
    });
    const limits = { ...LIMITS, readBodyOf: [404] };
    expect((await fetcher.fetch("https://ricette.example.it/a", LIMITS)).body).toBe("");
    expect(await fetcher.fetch("https://ricette.example.it/a", limits)).toMatchObject({ status: 404, body: '{"id":"x"}' });
    expect(await reason(fetcher.fetch("https://ricette.example.it/big", limits))).toBe("too_large");
  });

  it("times out as a retryable failure", async () => {
    const transport: Transport = ({ signal }) =>
      new Promise((_, reject) => signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    const fetcher = new SafeFetcher({ userAgent: "t", resolver: async () => [{ address: PUBLIC, family: 4 }], transport });
    expect(await reason(fetcher.fetch("https://ricette.example.it/a", { ...LIMITS, timeoutMs: 50 }))).toBe("timeout");
  });
});
