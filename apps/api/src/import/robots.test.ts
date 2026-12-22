import { describe, expect, it } from "vitest";
import { RobotsCache, robotsAllow, robotsAllowAI, robotsRules } from "./robots.ts";
import { SafeFetcher, type Transport } from "./safe-fetch.ts";

const allows = (text: string, path: string) => robotsAllow(robotsRules(text).ours, new URL(path, "https://cucina.example.it"));

const allowsAI = (text: string, path: string) => robotsAllowAI(robotsRules(text), new URL(path, "https://cucina.example.it"));

describe("robots.txt and AI", () => {
  it.each(["ClaudeBot", "Claude-User", "anthropic-ai", "GPTBot", "ChatGPT-User", "OAI-SearchBot", "Google-Extended", "CCBot", "PerplexityBot", "Perplexity-User", "Applebot-Extended", "Bytespider", "meta-externalagent", "meta-externalfetcher", "Amazonbot", "cohere-ai", "MistralAI-User", "DuckAssistBot"])("%s kept out of the page is a no", (name) => {
    expect(allowsAI(`User-agent: ${name}\nDisallow: /`, "/ricette/torta")).toBe(false);
    expect(allowsAI(`User-agent: Altro\nUser-agent: ${name.toLowerCase()}/1.0\nDisallow: /ricette/`, "/ricette/torta")).toBe(false);
    expect(allowsAI(`User-agent: ${name}\nDisallow: /privato/`, "/ricette/torta")).toBe(true);
    expect(allowsAI(`User-agent: ${name}\nDisallow:`, "/ricette/torta")).toBe(true);
  });

  it("one name is enough, also when another is let in; other robots do not count", () => {
    expect(allowsAI("User-agent: GPTBot\nAllow: /\n\nUser-agent: CCBot\nDisallow: /", "/torta")).toBe(false);
    expect(allowsAI("User-agent: Googlebot\nDisallow: /", "/torta")).toBe(true);
    expect(allowsAI("", "/torta")).toBe(true);
  });

  it("does not change what we may open", () => {
    expect(allows("User-agent: ClaudeBot\nDisallow: /", "/torta")).toBe(true);
  });
});

describe("robots.txt", () => {
  it("allows everything without rules, or with an empty Disallow", () => {
    expect(allows("", "/ricetta")).toBe(true);
    expect(allows("User-agent: *\nDisallow:", "/ricetta")).toBe(true);
    expect(allows("<html>non trovata</html>", "/ricetta")).toBe(true);
  });

  it("follows the group for our name when there is one, else the one for everybody", () => {
    const text = "User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /privato/ # solo noi\n\nUser-agent: Altro\nuser-agent: BohFame/1.0\nDisallow: /ricette/";
    expect(allows(text, "/ricette/torta")).toBe(false);
    expect(allows(text, "/privato/torta")).toBe(true);
    const others = "User-agent: Googlebot\nDisallow: /\nUser-agent: *\nCrawl-delay: 3\nDisallow: /privato/";
    expect(allows(others, "/ricette/torta")).toBe(true);
    expect(allows(others, "/privato/torta")).toBe(false);
  });

  it("the longest rule wins, and Allow on a tie", () => {
    const text = "User-agent: *\nDisallow: /\nAllow: /ricette/\nDisallow: /ricette/bozze\nDisallow: /pari\nAllow: /pari";
    expect(allows(text, "/ricette/torta")).toBe(true);
    expect(allows(text, "/ricette/bozze/1")).toBe(false);
    expect(allows(text, "/altro")).toBe(false);
    expect(allows(text, "/pari")).toBe(true);
  });

  it("understands * and a final $, on the query too", () => {
    const text = "User-agent: *\nDisallow: /*?stampa=\nDisallow: /*.pdf$\nDisallow: /a*b*b$";
    expect(allows(text, "/torta?stampa=1")).toBe(false);
    expect(allows(text, "/torta.pdf")).toBe(false);
    expect(allows(text, "/torta.pdf?x=1")).toBe(true);
    expect(allows(text, "/ab")).toBe(true);
    expect(allows(text, "/abb")).toBe(false);
  });

  it("compares accents and encoded letters as the same", () => {
    const text = "User-agent: *\nDisallow: /caffè\nDisallow: /pur%c3%a8\nDisallow: /%7Eanna";
    expect(allows(text, "/~anna")).toBe(false);
    expect(allows(text, "/caffè/freddo")).toBe(false);
    expect(allows(text, "/caff%c3%a8")).toBe(false);
    expect(allows(text, "/purè")).toBe(false);
    expect(allows(text, "/torta")).toBe(true);
  });

  it("of a file too long reads the beginning, without its last half line", async () => {
    const start = "User-agent: *\nDisallow: /privato\n";
    const fill = `${"#".repeat(1_000)}\n`.repeat(523);
    // The limit falls right after «Disallow: /»: half of a rule that would close the whole site.
    const text = `${start}${fill}#${"-".repeat(512 * 1024 - start.length - fill.length - 13)}\nDisallow: /altro\n`;
    const transport: Transport = async () => ({
      status: 200,
      headers: { "content-type": "text/plain" },
      body: (async function* () {
        yield Buffer.from(text);
      })(),
      dispose: () => {},
    });
    const fetcher = new SafeFetcher({ userAgent: "test", resolver: async () => [{ address: "93.184.215.14", family: 4 }], transport });
    const may = (path: string) => new RobotsCache().allows(fetcher, new URL(path, "https://cucina.example.it"), () => true, 0);
    expect(text.slice(0, 512 * 1024).endsWith("\nDisallow: /")).toBe(true);
    expect(await may("/privato/x")).toBe(false);
    expect(await may("/torta")).toBe(true);
  });

  it("does not take a wait we cut short for a site without rules", async () => {
    const transport: Transport = async ({ signal }) => {
      await new Promise((resolve, reject) => {
        setTimeout(resolve, 100);
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      });
      return {
        status: 200,
        headers: { "content-type": "text/plain" },
        body: (async function* () {
          yield Buffer.from("User-agent: *\nDisallow: /");
        })(),
        dispose: () => {},
      };
    };
    const fetcher = new SafeFetcher({ userAgent: "test", resolver: async () => [{ address: "93.184.215.14", family: 4 }], transport });
    const cache = new RobotsCache();
    const may = (timeoutMs?: number) => cache.allows(fetcher, new URL("https://cucina.example.it/torta"), () => true, 0, timeoutMs);
    await expect(may(20)).rejects.toMatchObject({ reason: "timeout" });
    expect(await may()).toBe(false);
  });

  it("a rule full of wildcards takes no time", () => {
    const from = performance.now();
    expect(allows(`User-agent: *\nDisallow: /${"*a".repeat(2_000)}$`, `/${"a".repeat(1_900)}b`)).toBe(true);
    expect(performance.now() - from).toBeLessThan(500);
  });

  it("reads a site's file once a day, and again soon when the site did not answer", async () => {
    let asked = 0;
    let status = 503;
    const transport: Transport = async () => {
      asked++;
      return {
        status,
        headers: { "content-type": "text/plain" },
        body: (async function* () {
          yield Buffer.from("User-agent: *\nDisallow: /privato");
        })(),
        dispose: () => {},
      };
    };
    const fetcher = new SafeFetcher({ userAgent: "test", resolver: async () => [{ address: "93.184.215.14", family: 4 }], transport });
    const cache = new RobotsCache();
    const may = (at: number) => cache.allows(fetcher, new URL("https://cucina.example.it/privato"), () => true, at);
    expect(await may(0)).toBe(true);
    status = 200;
    expect(await may(60_000)).toBe(true);
    expect(await may(11 * 60_000)).toBe(false);
    expect(await may(20 * 3_600_000)).toBe(false);
    expect(asked).toBe(2);
  });
});
