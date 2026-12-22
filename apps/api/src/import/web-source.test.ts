import { describe, expect, it } from "vitest";
import { readPageApart } from "./page-apart.ts";
import { isOwnCanonical, isWebHost, siteName } from "./web-source.ts";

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

describe("a page read in a thread of its own", () => {
  const url = "https://www.cucina.it/torta";
  const html = (body: string) => ({ body, contentType: "text/html", url });
  const recipe = (r: object) => html(`<script type="application/ld+json">${JSON.stringify({ "@type": "Recipe", name: "Torta", recipeIngredient: ["3 uova"], recipeInstructions: "Cuoci.", ...r })}</script>`);

  it("reads a recipe, trimmed to what a draft can use", async () => {
    const read = await readPageApart(recipe({ recipeIngredient: Array.from({ length: 400 }, () => "uova ".repeat(2_000)) }));
    if (read.kind !== "recipe") throw new Error(read.kind);
    expect(read.draft.recipe.title).toBe("Torta");
    expect(JSON.stringify(read.recipe).length).toBeLessThan(2_000_000);
  });

  it("gives up on a page that takes too long, or too much memory, and the process goes on", async () => {
    // Quadratic for the regular expressions that turn HTML into text.
    const slow = await readPageApart(html(`<title>x</title>${"<script ".repeat(600_000)}`), 1_500);
    expect(["too_heavy", "none", "title"]).toContain(slow.kind);
    const stuck = await readPageApart(recipe({ recipeInstructions: "<".repeat(4_000_000) }), 300);
    expect(stuck).toEqual({ kind: "too_heavy" });
    const huge = await readPageApart(html(`<script type="application/ld+json">[${"{},".repeat(12_000_000)}{}]</script>`), 20_000);
    expect(huge.kind).not.toBe("recipe");
  }, 40_000);
});
