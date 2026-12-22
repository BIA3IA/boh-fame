import { describe, expect, it } from "vitest";
import { readPageApart } from "./page-apart.ts";
import { isOwnCanonical, isWebHost, paceKey, siteName } from "./web-source.ts";

const REGISTRY = [{ allowedHosts: ["ricette.example.it", "www.example.it"] }, { allowedHosts: [] }];

describe("which sites are «Altri siti»", () => {
  it.each([
    ["www.cucina-di-prova.it", true],
    ["blog.example.it", true],
    ["RICETTE.example.it", false],
    ["www.example.it.", false],
    ["localhost", false],
    ["bohfame.example.com", false],
    ["www.tiktok.com", false],
    ["m.facebook.com", false],
    ["youtu.be", false],
    ["nontiktok.com", true],
  ])("%s → %s", (host, expected) => {
    expect(isWebHost(host, REGISTRY, "https://bohfame.example.com")).toBe(expected);
  });

  it("is named after its host", () => {
    expect(siteName("https://www.cucina-di-prova.it/torta")).toBe("cucina-di-prova.it");
  });
});

describe("the address a page declares", () => {
  const page = new URL("https://www.cucina.it/torta?x=1");
  it.each([
    ["https://www.cucina.it/torta", true],
    ["https://cucina.it/torta", true],
    ["https://m.cucina.it/torta", true],
    ["http://www.cucina.it/torta", false],
    ["https://www.cucina.it:8443/torta", false],
    ["https://altra.it/torta", false],
    ["https://www.cucina.it/", false],
  ])("%s → %s", (candidate, expected) => {
    expect(isOwnCanonical(new URL(candidate), page)).toBe(expected);
  });
});

it("a short name is not taken for a prefix", () => {
  expect(isOwnCanonical(new URL("https://amp.it/torta"), new URL("https://m.it/torta"))).toBe(false);
  expect(isOwnCanonical(new URL("https://m.it/torta"), new URL("https://www.m.it/torta"))).toBe(true);
});

it.each([
  ["www.cucina.it", "cucina.it"],
  ["a.b.cucina.it", "cucina.it"],
  ["cucina.it", "cucina.it"],
  ["www.cucina.co.uk", "cucina.co.uk"],
])("the pace of %s is that of %s", (host, expected) => {
  expect(paceKey(host)).toBe(expected);
});

describe("a page read in a thread of its own", () => {
  const url = "https://www.cucina.it/torta";
  const html = (body: string) => ({ body, contentType: "text/html", url });
  const recipe = (r: object) => html(`<script type="application/ld+json">${JSON.stringify({ "@type": "Recipe", name: "Torta", recipeIngredient: ["3 uova"], recipeInstructions: "Cuoci.", ...r })}</script>`);

  it("reads a recipe, trimmed to what a draft can use", async () => {
    const read = await readPageApart(recipe({ recipeIngredient: Array.from({ length: 400 }, () => "uova ".repeat(2_000)) }));
    // Two hundred ingredients of eight thousand letters: still no recipe.
    expect(read.kind).toBe("too_heavy");
    const long = await readPageApart(recipe({ recipeIngredient: Array.from({ length: 400 }, (_, i) => `${i} uova`), recipeInstructions: "Mescola. ".repeat(5_000) }));
    if (long.kind !== "recipe") throw new Error(long.kind);
    expect(long.draft.recipe.title).toBe("Torta");
    expect(long.recipe.ingredients).toHaveLength(200);
  });

  it("says when its thread broke", async () => {
    const broken: string[] = [];
    expect(await readPageApart({ body: "", contentType: "text/html", url: "non un indirizzo" }, undefined, (err) => broken.push(err.message))).toEqual({ kind: "unreadable" });
    expect(broken).toHaveLength(1);
  });

  it("gives up on a page that takes too long, or too much memory, and the process goes on", async () => {
    const stuck = await readPageApart(recipe({ recipeInstructions: "<".repeat(4_000_000) }), 300);
    expect(stuck).toEqual({ kind: "too_heavy" });
    const huge = await readPageApart(html(`<script type="application/ld+json">[${"{},".repeat(12_000_000)}{}]</script>`), 20_000);
    expect(huge.kind).not.toBe("recipe");
  }, 40_000);
});
