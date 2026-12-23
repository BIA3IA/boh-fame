import { lookup as dnsLookup } from "node:dns/promises";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { pipeline, Readable, type Transform } from "node:stream";
import zlib from "node:zlib";

/**
 * The only network client allowed to fetch third-party pages (spec §23.3, §20.8).
 *
 * - HTTPS only, default port, no credentials, no IP literals; hosts from an exact list, or
 *   from a rule for the sites not in the registry (./web-source.ts).
 * - DNS is resolved here and every address must be public; the connection is pinned
 *   to the validated address (no second, uncontrolled resolution) while TLS still
 *   verifies the certificate for the hostname.
 * - At most 3 redirects, each one validated again from scratch.
 * - Total timeout, decompressed size limit, HTML / JSON(-LD) content types only.
 *
 * Resolver and transport are injectable so tests never touch the network.
 */

export type FetchFailure =
  | "invalid_url"
  | "scheme"
  | "credentials"
  | "port"
  | "ip_literal"
  | "host_not_allowed"
  | "dns"
  | "private_address"
  | "redirect_limit"
  | "too_large"
  | "content_type"
  | "timeout"
  | "network";

const RETRYABLE: ReadonlySet<FetchFailure> = new Set(["dns", "timeout", "network"]);

export class SafeFetchError extends Error {
  readonly reason: FetchFailure;
  readonly retryable: boolean;
  constructor(reason: FetchFailure, detail?: string) {
    super(detail ? `${reason}: ${detail}` : reason);
    this.name = "SafeFetchError";
    this.reason = reason;
    this.retryable = RETRYABLE.has(reason);
  }
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}
export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

export interface TransportRequest {
  url: URL;
  /** Already validated: the transport must connect to this address and nowhere else. */
  address: ResolvedAddress;
  headers: Record<string, string>;
  signal: AbortSignal;
  /** Socket inactivity limit (default 5 s); the total timeout is the signal. */
  idleTimeoutMs?: number;
}
export interface TransportResponse {
  status: number;
  headers: Record<string, string | undefined>;
  body: AsyncIterable<Uint8Array>;
  /** Release the connection without reading the body. */
  dispose(): void;
}
export type Transport = (req: TransportRequest) => Promise<TransportResponse>;

/** An exact list of hosts, or a rule that says whether a (normalized) host may be opened. */
export type AllowedHosts = readonly string[] | ((host: string) => boolean);

export interface FetchLimits {
  allowedHosts: AllowedHosts;
  maxBytes: number;
  timeoutMs: number;
  maxRedirects?: number;
  /**
   * false: a redirect is returned (status + `location`) instead of followed, and
   * no body is read. Used to resolve short links without opening the page behind them.
   */
  followRedirects?: boolean;
  /** true: of a body over `maxBytes` keep the beginning instead of refusing it. */
  cut?: boolean;
  /** Accept header; default: HTML and JSON-LD pages. */
  accept?: string;
  /** Content types accepted instead of HTML and JSON. */
  contentTypes?: readonly string[];
  /** Refusals whose body is read like an answer, with the same checks: an API may say why there (a 404 «product_not_found»). */
  readBodyOf?: readonly number[];
  /** Socket inactivity limit; default 5 s. A slow API may need longer (still bounded by timeoutMs). */
  idleTimeoutMs?: number;
  /**
   * Extra request headers an API needs (e.g. Esselunga's `X-PAGE-PATH`). Only `X-…`
   * headers pass: they can never replace the User-Agent, Accept, encoding or carry credentials.
   */
  extraHeaders?: Readonly<Record<string, string>>;
}

export interface SafeFetchResult {
  status: number;
  /** Final URL after redirects. */
  url: URL;
  contentType: string | null;
  /** Decoded text; empty for non-2xx answers, whose body is read only when `readBodyOf` names them. */
  body: string;
  retryAfterSeconds: number | null;
  /** Absolute redirect target, only when followRedirects is false and the answer is a redirect. */
  location?: string | null;
}

// ---------------------------------------------------------------------------
// Address classification
// ---------------------------------------------------------------------------

const V4_BLOCKED: Array<[string, number]> = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata (169.254.169.254)
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved + broadcast
];

/** IPv6: only global unicast (2000::/3) is public, minus the special ranges inside it. */
const V6_BLOCKED_IN_GLOBAL: Array<[string, number]> = [
  ["2001::", 23], // IETF protocol assignments (Teredo, ORCHID, ...)
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4: embeds arbitrary IPv4
  ["3fff::", 20], // documentation (RFC 9637)
];

const v4Blocked = new BlockList();
for (const [net, prefix] of V4_BLOCKED) v4Blocked.addSubnet(net, prefix, "ipv4");
const v6Global = new BlockList();
v6Global.addSubnet("2000::", 3, "ipv6");
const v6Blocked = new BlockList();
for (const [net, prefix] of V6_BLOCKED_IN_GLOBAL) v6Blocked.addSubnet(net, prefix, "ipv6");

/**
 * True only for publicly routable unicast addresses. Loopback, private, link-local,
 * CGNAT, multicast, documentation, IPv6 ULA/link-local and every IPv4-mapped or
 * -embedded IPv6 form are refused (they live outside 2000::/3 or in its blocked parts).
 */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !v4Blocked.check(address, "ipv4");
  if (family === 6) return v6Global.check(address, "ipv6") && !v6Blocked.check(address, "ipv6");
  return false;
}

// ---------------------------------------------------------------------------
// URL validation
// ---------------------------------------------------------------------------

export function parseTargetUrl(input: string | URL): URL {
  if (input instanceof URL) return new URL(input.href);
  try {
    return new URL(input.trim());
  } catch {
    throw new SafeFetchError("invalid_url");
  }
}

export function normalizeHost(hostname: string): string {
  return hostname.toLowerCase().replace(/\.$/, "");
}

/** Static checks, no network. `allowHttp` exists for injected test transports only. */
export function validateTarget(url: URL, allowedHosts: AllowedHosts, allowHttp = false): void {
  if (url.protocol !== "https:" && !(allowHttp && url.protocol === "http:")) throw new SafeFetchError("scheme", url.protocol);
  if (url.username || url.password) throw new SafeFetchError("credentials");
  if (url.port !== "" && !allowHttp) throw new SafeFetchError("port", url.port);
  const host = normalizeHost(url.hostname);
  if (isIP(host.replace(/^\[|\]$/g, ""))) throw new SafeFetchError("ip_literal");
  if (!(typeof allowedHosts === "function" ? allowedHosts(host) : allowedHosts.map(normalizeHost).includes(host))) throw new SafeFetchError("host_not_allowed", host);
}

// ---------------------------------------------------------------------------
// Defaults: system DNS and node:https pinned to the validated address
// ---------------------------------------------------------------------------

export const systemResolver: Resolver = async (hostname) => {
  try {
    const rows = await dnsLookup(hostname, { all: true, verbatim: true });
    return rows.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
  } catch {
    throw new SafeFetchError("dns");
  }
};

type LookupCallback = (err: Error | null, address: string | Array<{ address: string; family: number }>, family?: number) => void;

export const httpsTransport: Transport = ({ url, address, headers, signal, idleTimeoutMs }) =>
  new Promise((resolve, reject) => {
    const req = https.request(
      {
        protocol: "https:",
        hostname: url.hostname,
        servername: url.hostname,
        port: 443,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers,
        signal,
        agent: false,
        timeout: idleTimeoutMs ?? 5_000,
        // Pin the socket to the address we validated: no second resolution.
        lookup: (_host: string, opts: { all?: boolean }, cb: LookupCallback) =>
          opts?.all ? cb(null, [{ address: address.address, family: address.family }]) : cb(null, address.address, address.family),
      },
      (res) => {
        const flat: Record<string, string | undefined> = {};
        for (const [k, v] of Object.entries(res.headers)) flat[k] = Array.isArray(v) ? v.join(", ") : v;
        resolve({ status: res.statusCode ?? 0, headers: flat, body: res, dispose: () => res.destroy() });
      },
    );
    req.on("timeout", () => req.destroy(new SafeFetchError("timeout", "idle")));
    req.on("error", (err) => reject(err));
    req.end();
  });

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

const ALLOWED_TYPES = ["text/html", "application/xhtml+xml", "application/ld+json", "application/json"];
/**
 * Lower-cased extra headers. Only application headers (`x-…`) pass, never
 * forwarding ones: the fetcher owns identity, encoding, framing and credentials.
 */
function extraHeaders(input: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input ?? {})) {
    const key = k.toLowerCase();
    if (/^x-[a-z0-9-]+$/.test(key) && !key.startsWith("x-forwarded-") && !/[\r\n]/.test(v)) out[key] = v;
  }
  return out;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export interface SafeFetcherOptions {
  userAgent: string;
  resolver?: Resolver;
  transport?: Transport;
  /** Tests only: accept http:// and explicit ports (local fixture servers). */
  allowHttp?: boolean;
}

export class SafeFetcher {
  private readonly resolver: Resolver;
  private readonly transport: Transport;
  private readonly userAgent: string;
  private readonly allowHttp: boolean;

  constructor(options: SafeFetcherOptions) {
    this.resolver = options.resolver ?? systemResolver;
    this.transport = options.transport ?? httpsTransport;
    this.userAgent = options.userAgent;
    this.allowHttp = options.allowHttp ?? false;
  }

  async fetch(input: string | URL, limits: FetchLimits): Promise<SafeFetchResult> {
    const maxRedirects = limits.maxRedirects ?? 3;
    const signal = AbortSignal.timeout(limits.timeoutMs);
    let url = parseTargetUrl(input);
    try {
      for (let hop = 0; ; hop++) {
        validateTarget(url, limits.allowedHosts, this.allowHttp);
        const address = await this.resolve(normalizeHost(url.hostname), signal);
        const res = await this.transport({
          url,
          address,
          headers: {
            ...extraHeaders(limits.extraHeaders),
            "user-agent": this.userAgent,
            accept: limits.accept ?? "text/html,application/xhtml+xml;q=0.9,application/ld+json;q=0.8",
            "accept-encoding": "gzip, deflate, br",
            "accept-language": "it-IT,it;q=0.9",
          },
          signal,
          idleTimeoutMs: limits.idleTimeoutMs,
        });
        const location = res.headers.location;
        if (REDIRECTS.has(res.status) && location && limits.followRedirects === false) {
          res.dispose();
          let target: string | null = null;
          try {
            target = new URL(location, url).href;
          } catch {
            throw new SafeFetchError("invalid_url", "redirect");
          }
          return { status: res.status, url, contentType: null, body: "", retryAfterSeconds: null, location: target };
        }
        if (REDIRECTS.has(res.status) && location) {
          res.dispose();
          if (hop >= maxRedirects) throw new SafeFetchError("redirect_limit");
          let next: URL;
          try {
            next = new URL(location, url);
          } catch {
            throw new SafeFetchError("invalid_url", "redirect");
          }
          url = next;
          continue;
        }
        const retryAfter = Number.parseInt(res.headers["retry-after"] ?? "", 10);
        const retryAfterSeconds = Number.isFinite(retryAfter) && retryAfter >= 0 ? retryAfter : null;
        const contentType = res.headers["content-type"] ?? null;
        if ((res.status < 200 || res.status >= 300) && !limits.readBodyOf?.includes(res.status)) {
          res.dispose();
          return { status: res.status, url, contentType, body: "", retryAfterSeconds };
        }
        const mime = (contentType ?? "").split(";")[0]!.trim().toLowerCase();
        if (!(limits.contentTypes ?? ALLOWED_TYPES).includes(mime)) {
          res.dispose();
          throw new SafeFetchError("content_type", mime || "none");
        }
        const declared = Number(res.headers["content-length"]);
        if (!limits.cut && !res.headers["content-encoding"] && Number.isFinite(declared) && declared > limits.maxBytes) {
          res.dispose();
          throw new SafeFetchError("too_large");
        }
        const bytes = await readLimited(res, limits.maxBytes, signal, limits.cut);
        return { status: res.status, url, contentType, body: decode(bytes, contentType, mime), retryAfterSeconds };
      }
    } catch (err) {
      if (err instanceof SafeFetchError) throw err;
      if (signal.aborted || (err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError"))) throw new SafeFetchError("timeout");
      throw new SafeFetchError("network", err instanceof Error ? err.message : undefined);
    }
  }

  private async resolve(host: string, signal: AbortSignal): Promise<ResolvedAddress> {
    let addresses: ResolvedAddress[];
    try {
      addresses = await withinTime(this.resolver(host), signal);
    } catch (err) {
      if (err instanceof SafeFetchError) throw err;
      throw new SafeFetchError("dns");
    }
    if (addresses.length === 0) throw new SafeFetchError("dns");
    // Every answer must be public: a mixed answer is a rebinding attempt or a misconfiguration.
    if (addresses.some((a) => !isPublicAddress(a.address))) throw new SafeFetchError("private_address");
    return addresses[0]!;
  }
}

/** A DNS lookup cannot be stopped: past the total timeout its answer is not waited for. */
function withinTime<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const late = () => reject(new SafeFetchError("timeout", "dns"));
    if (signal.aborted) late();
    signal.addEventListener("abort", late, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", late));
  });
}

const decoders: Record<string, () => Transform> = {
  gzip: () => zlib.createGunzip(),
  "x-gzip": () => zlib.createGunzip(),
  deflate: () => zlib.createInflate(),
  br: () => zlib.createBrotliDecompress(),
};

/** Reads the body, decompressing if needed, and stops as soon as the decoded size exceeds the limit. */
async function readLimited(res: TransportResponse, maxBytes: number, signal: AbortSignal, cut = false): Promise<Buffer> {
  const encoding = (res.headers["content-encoding"] ?? "identity").toLowerCase().trim();
  const source = Readable.from(res.body);
  let stream: Readable = source;
  if (encoding !== "identity") {
    const decoder = Object.hasOwn(decoders, encoding) ? decoders[encoding]!() : null;
    if (!decoder) {
      res.dispose();
      throw new SafeFetchError("content_type", `encoding ${encoding}`);
    }
    // Not `source.pipe(decoder)`: an answer broken halfway would be an error nobody listens to, and
    // stop the process. Here it reaches the decoder, and the loop below.
    stream = pipeline(source, decoder, () => {});
  }
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      total += chunk.length;
      if (total > maxBytes && !cut) throw new SafeFetchError("too_large");
      chunks.push(chunk);
      if (total > maxBytes) break;
    }
  } catch (err) {
    source.destroy();
    res.dispose();
    if (err instanceof SafeFetchError) throw err;
    throw new SafeFetchError(signal.aborted ? "timeout" : "network", "body");
  }
  if (total > maxBytes) {
    source.destroy();
    res.dispose();
  }
  return Buffer.concat(chunks).subarray(0, maxBytes);
}

/** As browsers do: the mark at the start of the file, the header, what the page says of itself in its first 1024 bytes. */
function charsetOf(bytes: Buffer, contentType: string | null, mime: string): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  const named = /charset=["']?([\w-]+)/i.exec(contentType ?? "")?.[1];
  if (named) return named.toLowerCase();
  const inPage = mime.includes("html") ? /<meta\s[^>]{0,300}?charset\s*=\s*["']?\s*([\w-]+)/i.exec(bytes.subarray(0, 1024).toString("latin1"))?.[1]?.toLowerCase() : undefined;
  // A page whose own tag could be read is not UTF-16, whatever it says.
  return !inPage || inPage.startsWith("utf-16") ? "utf-8" : inPage;
}

function decode(bytes: Buffer, contentType: string | null, mime: string): string {
  const charset = charsetOf(bytes, contentType, mime);
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}
