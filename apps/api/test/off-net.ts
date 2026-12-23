import { readFileSync } from "node:fs";
import { gs1CheckDigit } from "@boh/domain";
import type { Resolver, Transport } from "../src/import/safe-fetch.ts";

/** A made-up product code: 952 is the prefix GS1 keeps for examples. */
export const testGtin = (n: number) => withCheck(`952${String(n).padStart(9, "0")}`);
/** A code a chain prints itself (it starts with 2). */
export const testShopCode = (n: number) => withCheck(`20${String(n).padStart(10, "0")}`);
const withCheck = (body: string) => `${body}${gs1CheckDigit(body)}`;

const fixture = (name: string) => readFileSync(new URL(`./fixtures/open-food-facts/${name}`, import.meta.url), "utf8");

type Answer = { status: number; body: string; type?: string; headers?: Record<string, string> };
export const OFF = {
  found: { status: 200, body: fixture("found.json") },
  noQuantity: { status: 200, body: fixture("found-no-quantity.json") },
  allergens: { status: 200, body: fixture("found-allergens.json") },
  notFound: { status: 404, body: fixture("not-found.json") },
  tooMany: { status: 429, body: fixture("rate-limited.json") },
  down: { status: 503, body: fixture("unavailable.html"), type: "text/html" },
  html: { status: 200, body: fixture("unavailable.html"), type: "text/html" },
} satisfies Record<string, Answer>;

/** A page with only these fields. */
export const offPage = (product: Record<string, unknown>): Answer => ({ status: 200, body: JSON.stringify({ code: "{{code}}", product, result: { id: "product_found" }, status: "success" }) });

/** Open Food Facts that lives in the process: `answers` by code, every other code is unknown to it. */
export function fakeOff() {
  const net = {
    answers: new Map<string, Answer>(),
    fallback: OFF.notFound as Answer,
    calls: [] as string[],
    headers: [] as Array<Record<string, string>>,
    /** Requests open together, at most. */
    peak: 0,
    /** Set: each request waits for it. */
    gate: null as Promise<void> | null,
  };
  let open = 0;
  const resolver: Resolver = async () => [{ address: "93.184.215.14", family: 4 }];
  const transport: Transport = async ({ url, headers }) => {
    net.calls.push(url.href);
    net.headers.push(Object.fromEntries(new Headers(headers as Record<string, string>)));
    net.peak = Math.max(net.peak, ++open);
    if (net.gate) await net.gate;
    open--;
    const code = url.pathname.split("/").at(-1)!;
    const answer = net.answers.get(code) ?? net.fallback;
    const bytes = Buffer.from(answer.body.replaceAll("{{code}}", code));
    return {
      status: answer.status,
      headers: { "content-type": answer.type ?? "application/json; charset=utf-8", ...answer.headers },
      body: (async function* () {
        yield bytes;
      })(),
      dispose: () => {},
    };
  };
  return { net, resolver, transport };
}
