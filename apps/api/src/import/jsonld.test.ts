import { RecipeInput } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { buildDraft } from "./draft.ts";
import { decodeEntities, extractRecipeFromPage, htmlToText, normalizePageUrl } from "./jsonld.ts";

// Synthetic fixtures written for these tests: no third-party content.
const page = (...blocks: unknown[]) =>
  `<!doctype html><html><head><title>Prova</title>${blocks
    .map((b) => `<script type="application/ld+json">${typeof b === "string" ? b : JSON.stringify(b)}</script>`)
    .join("")}</head><body><h1>Prova</h1></body></html>`;
const BASE = new URL("https://ricette.example.it/Torta-di-prova.html");

const graphRecipe = {
  "@context": "https://schema.org",
  "@graph": [
    { "@type": "WebSite", name: "Sito di prova" },
    { "@type": "BreadcrumbList", itemListElement: [] },
    {
      "@type": ["Recipe", "NewsArticle"],
      "@id": "https://ricette.example.it/Torta-di-prova.html#recipe",
      name: "Torta di prova &amp; crema",
      author: [{ "@type": "Person", name: "Cuoca Sintetica" }],
      image: [{ "@type": "ImageObject", url: "/img/torta.jpg" }],
      recipeYield: ["8", "8 persone"],
      prepTime: "PT30M",
      cookTime: "PT45M",
      recipeCategory: "Dolci",
      recipeIngredient: ["200 g di farina 00", "3 uova", "Per la crema:", "500 ml di latte", "zucchero q.b."],
      recipeInstructions: [
        {
          "@type": "HowToSection",
          name: "Per la base",
          itemListElement: [
            { "@type": "HowToStep", position: 2, text: "Unite la farina." },
            { "@type": "HowToStep", position: 1, text: "Sbattete le <b>uova</b>." },
          ],
        },
        { "@type": "HowToSection", name: "Per la crema", itemListElement: [{ "@type": "HowToStep", text: "Scaldate il latte.<br>Mescolate bene." }] },
        "Servite fredda.",
      ],
    },
  ],
};

describe("JSON-LD extraction (AC-05)", () => {
  it("reads a Recipe inside @graph with multiple @type values, keeping order and sections", () => {
    const r = extractRecipeFromPage(page(graphRecipe), "text/html", BASE);
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.recipe.title).toBe("Torta di prova & crema");
    expect(r.recipe.author).toBe("Cuoca Sintetica");
    expect(r.recipe.imageUrl).toBe("https://ricette.example.it/img/torta.jpg");
    expect(r.recipe.steps).toEqual([
      { section: "Per la base", text: "Sbattete le uova." },
      { section: "Per la base", text: "Unite la farina." },
      { section: "Per la crema", text: "Scaldate il latte." },
      { section: "Per la crema", text: "Mescolate bene." },
      { section: null, text: "Servite fredda." },
    ]);
  });

  it("reads a top-level array and a plain instructions string with numbered lines", () => {
    const arr = [
      { "@type": "Organization", name: "X" },
      {
        "@type": "Recipe",
        name: "Pasta veloce",
        recipeYield: 2,
        recipeIngredient: ["160 g di spaghetti"],
        recipeInstructions: "<ol><li>1. Cuocete la pasta.</li><li>2. Scolatela.</li></ol>",
      },
    ];
    const r = extractRecipeFromPage(page(arr), "text/html", BASE);
    expect(r.kind === "ok" && r.recipe.steps.map((s) => s.text)).toEqual(["Cuocete la pasta.", "Scolatela."]);
    expect(r.kind === "ok" && r.recipe.yieldCandidates).toEqual(["2"]);
  });

  it("reads HowToStep lists without sections and a JSON-LD document served as JSON", () => {
    const doc = { "@type": "Recipe", name: "Uova sode", recipeIngredient: ["2 uova"], recipeInstructions: [{ "@type": "HowToStep", name: "Bollite", text: "Bollite 8 minuti." }] };
    const r = extractRecipeFromPage(JSON.stringify(doc), "application/ld+json", BASE);
    expect(r.kind === "ok" && r.recipe.steps).toEqual([{ section: null, text: "Bollite 8 minuti." }]);
  });

  it("tolerates broken blocks and raw control characters", () => {
    const html = page("{ not json", `{"@type":"Recipe","name":"Riga\nspezzata","recipeIngredient":["1 limone"]}`);
    const r = extractRecipeFromPage(html, "text/html", BASE);
    expect(r.kind === "ok" && r.recipe.title).toBe("Riga spezzata");
  });

  it("reports no recipe and never invents one", () => {
    expect(extractRecipeFromPage(page({ "@type": "Article", name: "Notizia" }), "text/html", BASE).kind).toBe("none");
    expect(extractRecipeFromPage("<html><body>niente</body></html>", "text/html", BASE).kind).toBe("none");
  });

  it("does not take the first of several recipes: MULTIPLE_RECIPES unless one is this page's", () => {
    const a = { "@type": "Recipe", name: "Suggerita A", url: "https://ricette.example.it/A.html" };
    const b = { "@type": "Recipe", name: "Suggerita B", url: "https://ricette.example.it/B.html" };
    expect(extractRecipeFromPage(page(a, b), "text/html", BASE)).toEqual({ kind: "multiple", count: 2 });
    const main = { "@type": "Recipe", name: "Quella giusta", url: "https://ricette.example.it/Torta-di-prova.html?utm_source=x" };
    const r = extractRecipeFromPage(page(a, main, b), "text/html", BASE);
    expect(r.kind === "ok" && r.recipe.title).toBe("Quella giusta");
  });

  it("uses the canonical link first among canonical candidates", () => {
    const html = page({ "@type": "Recipe", name: "X" }).replace("<head>", '<head><link href="/Canonica.html" rel="canonical">');
    const r = extractRecipeFromPage(html, "text/html", BASE);
    expect(r.kind === "ok" && r.canonicalCandidates[0]).toBe("https://ricette.example.it/Canonica.html");
  });
});

const HASHED = [["32"], ["6", "6 pezzi"], ["4 servings"], ["circa 20"], ["12 bignè"], ["500 g"], ["4-6 persone"], ["una teglia"], []];

describe("draft normalization", () => {
  const extracted = () => {
    const r = extractRecipeFromPage(page(graphRecipe), "text/html", BASE);
    if (r.kind !== "ok") throw new Error("fixture");
    return r.recipe;
  };

  it("parses ingredients with sections, yield and separate times without summing them", () => {
    const d = buildDraft(extracted());
    expect(d.recipe.yield).toEqual({ raw: "8 persone", kind: "servings", value: "8" });
    expect(d.recipe.times).toMatchObject({ prepMinutes: 30, cookMinutes: 45, totalMinutes: null, totalIsDerived: false });
    expect(d.notes.some((n) => n.field === "times" && /la somma la proponiamo soltanto/.test(n.message))).toBe(true);
    expect(d.recipe.ingredients.map((l) => [l.name, l.section, l.quantityKind])).toEqual([
      ["farina 00", null, "exact"],
      ["uova", null, "exact"],
      ["latte", "Per la crema", "exact"],
      ["zucchero", "Per la crema", "to_taste"],
    ]);
    expect(d.recipe.steps.map((s) => s.section)).toEqual(["Per la base", "Per la base", "Per la crema", "Per la crema", null]);
    expect(RecipeInput.safeParse(d.recipe).success).toBe(true);
  });

  it("maps an unambiguous category and marks it inferred; leaves ambiguous ones to the user", () => {
    const d = buildDraft(extracted());
    expect(d.recipe.categories).toEqual(["dolci"]);
    expect(d.resolutions.categories).toEqual({ original: "Dolci", method: "category-map", status: "inferred" });
    const mixed = buildDraft({ ...extracted(), categories: ["Primi piatti", "Secondi piatti"] });
    expect(mixed.recipe.categories).toEqual([]);
    expect(mixed.resolutions.categories!.status).toBe("unresolved");
    const unknown = buildDraft({ ...extracted(), categories: ["Ricette della domenica"] });
    expect(unknown.recipe.categories).toEqual([]);
  });

  it("gives an import with no category one from its keywords or its title, marked as a guess", () => {
    const kw = buildDraft({ ...extracted(), categories: [], keywords: ["veloce", "Secondi piatti"] });
    expect(kw.recipe.categories).toEqual(["secondi"]);
    expect(kw.resolutions.categories).toEqual({ original: "veloce, Secondi piatti", method: "category-map:keywords", status: "inferred" });
    const byTitle = buildDraft({ ...extracted(), categories: [], keywords: [], title: "Lasagne alla bolognese" });
    expect(byTitle.recipe.categories).toEqual(["primi"]);
    expect(byTitle.resolutions.categories).toMatchObject({ method: "category-from-title", status: "inferred" });
    expect(byTitle.notes.some((n) => n.field === "categories" && /dal titolo sembra Primi/.test(n.message))).toBe(true);
    const none = buildDraft({ ...extracted(), categories: [], keywords: [], title: "La ricetta della nonna" });
    expect(none.recipe.categories).toEqual([]);
    expect(none.notes.some((n) => n.field === "categories" && n.level === "warning")).toBe(true);
  });

  it("estimates a difficulty from time and steps, marks it inferred, and leaves it unknown with neither", () => {
    // 45 minutes of cooking (longest phase, no total) and 5 steps: easy.
    const d = buildDraft(extracted());
    expect(d.recipe.difficulty).toBe("easy");
    expect(d.resolutions.difficulty).toEqual({ original: null, method: "difficulty-from-time-and-steps", status: "inferred" });
    expect(d.notes.some((n) => n.field === "difficulty" && /Facile/.test(n.message))).toBe(true);
    const bare = buildDraft({ ...extracted(), prepTime: null, cookTime: null, totalTime: null, steps: [] });
    expect(bare.recipe.difficulty).toBe("unknown");
    expect(bare.resolutions.difficulty!.status).toBe("unresolved");
  });

  it("takes the photo numbers out of the steps and keeps the quantities", () => {
    const d = buildDraft({
      ...extracted(),
      steps: [
        { section: null, text: "Tritate la cipolla 1 . Unite un filo d'olio 2 e cuocete per 5 minuti." },
        { section: null, text: "Versate il riso 3 e tostatelo per 3 minuti 4 ." },
      ],
    });
    expect(d.recipe.steps.map((st) => st.text)).toEqual([
      "Tritate la cipolla. Unite un filo d'olio e cuocete per 5 minuti.",
      "Versate il riso e tostatelo per 3 minuti.",
    ]);
  });

  it("hashes what the source says, not our guesses", () => {
    // Keywords only steer the guess: two readings that differ in the guessed category hash the same.
    const fromTitle = buildDraft({ ...extracted(), categories: [] });
    const fromKeywords = buildDraft({ ...extracted(), categories: [], keywords: ["Secondi piatti"] });
    expect(fromTitle.recipe.categories).toEqual(["dolci"]);
    expect(fromKeywords.recipe.categories).toEqual(["secondi"]);
    expect(fromKeywords.sourceContentHash).toBe(fromTitle.sourceContentHash);
    // A category the source declares is content: it changes the hash.
    expect(buildDraft(extracted()).sourceContentHash).not.toBe(fromTitle.sourceContentHash);
  });

  it("keeps an unreadable yield as text with no value, and flags it", () => {
    const d = buildDraft({ ...extracted(), yieldCandidates: ["una teglia"] });
    expect(d.recipe.yield).toEqual({ raw: "una teglia", kind: "unknown", value: null });
    expect(d.notes.some((n) => n.field === "yield" && n.level === "warning")).toBe(true);
  });

  it.each([
    [["6", "6 pezzi"], "6 pezzi", "pieces", "6"],
    [["8", "8 persone"], "8 persone", "servings", "8"],
    [["4", "4 servings"], "4 servings", "servings", "4"],
    [["32", "8 persone", "32 pezzi"], "32 pezzi", "pieces", "32"],
    [["6", "1 torta"], "6", "servings", "6"],
    [["32", "1 torta"], "1 torta", "pieces", "1"],
    [["una teglia", "6"], "6", "servings", "6"],
  ])("the yield that says what it counts wins: %j", (yieldCandidates, raw, kind, value) => {
    const d = buildDraft({ ...extracted(), yieldCandidates });
    expect(d.recipe.yield).toEqual({ raw, kind, value });
    expect(d.notes.filter((n) => n.field === "yield")).toEqual([]);
  });

  it("a number alone too big for people is asked, not guessed; a small one is people as before", () => {
    const d = buildDraft({ ...extracted(), yieldCandidates: ["32"] });
    expect(d.recipe.yield).toEqual({ raw: "32", kind: "unknown", value: null });
    expect(d.resolutions.yield).toMatchObject({ original: "32", status: "unresolved" });
    expect(d.notes.filter((n) => n.field === "yield")).toEqual([{ field: "yield", level: "warning", message: expect.stringContaining("La fonte scrive solo «32»: sono persone o pezzi?") }]);
    expect(buildDraft({ ...extracted(), yieldCandidates: ["6"] }).recipe.yield).toEqual({ raw: "6", kind: "servings", value: "6" });
    // A small range is people: the old note.
    expect(buildDraft({ ...extracted(), yieldCandidates: ["4-6"] }).notes.find((n) => n.field === "yield")!.message).toMatch(/^Non abbiamo capito/);
  });

  it.each([
    ["Polpette: con queste dosi circa 32 pezzi.", "32 pezzi"],
    ["Fatte in casa. 32 Pezzi, pronti in poco.", "32 pezzi"],
    ["Un buffet per 32 persone", "32 persone"],
    ["Da 30 a 32 pezzi", null],
    ["Da 30-32 pezzi", null],
    ["Sono 132 pezzi, o 40 pezzi", null],
    ["32 pezzi per 32 persone", null],
    ["Cuocete 32 minuti", null],
  ])("the description can say what the number is: %s", (description, raw) => {
    const d = buildDraft({ ...extracted(), description, yieldCandidates: ["32"] });
    expect(d.recipe.yield.raw).toBe(raw ?? "32");
    expect(d.recipe.yield.kind === "unknown").toBe(raw === null);
    expect(d.notes.find((n) => n.field === "yield")!.level).toBe(raw ? "info" : "warning");
  });

  it("a page imported before these rules has the same hash: still «già importata»", () => {
    // Computed with the reading in production until 24/12/2026.
    const hash = (yieldCandidates: string[]) => buildDraft({ ...extracted(), yieldCandidates }).sourceContentHash;
    expect(Object.fromEntries(HASHED.map((c) => [c.join("|"), hash(c)]))).toMatchInlineSnapshot(`
      {
        "": "d88e9c276498be7e9fc574adb2b2cd43538fdd1d177d8858b3e741fb3a61e613",
        "12 bignè": "734fb4d3f3027ae92eacf6125325913cc57795464b12f445bc1a4829d7e8dc58",
        "32": "94447777d5bd4b49c14dff51c60dc358ea43c6ced3fcaed03f18b9bdc569f3ea",
        "4 servings": "e781b67ad295c3addfc79d67405b7b745baf18e365010eb7b30c03c78c73240d",
        "4-6 persone": "918b0512c668a96261f2141d06847cc73826ff091c27912b7c296e1adcacef28",
        "500 g": "c2ea54c43092db898e768e0094fdf662c62f98ceff13a5c365213d8b4c0ee2e7",
        "6|6 pezzi": "1822d49e1c5d236c801b4775816da2ec791fa09fe67c67810d59164198418a32",
        "circa 20": "f5c5a11b8eafb605a4c88a3ede459ca1d376de6e40406dba65de9ce612fe8e7a",
        "una teglia": "f5cf94c6e63df3ae56727d2667d784e884b6bd68637766807bc41f0bc7584fee",
      }
    `);
  });

  it("uses a declared total time as confirmed, and flags an inconsistent one", () => {
    const ok = buildDraft({ ...extracted(), totalTime: "PT1H30M" });
    expect(ok.recipe.times.totalMinutes).toBe(90);
    expect(ok.resolutions.times!.status).toBe("confirmed");
    const bad = buildDraft({ ...extracted(), totalTime: "PT20M" });
    expect(bad.notes.some((n) => /più corto/.test(n.message))).toBe(true);
  });

  it("a total of zero minutes is unknown, not a time", () => {
    const d = buildDraft({ ...extracted(), totalTime: "PT0M" });
    expect(d.recipe.times).toMatchObject({ prepMinutes: 30, cookMinutes: 45, totalMinutes: null });
    expect(d.resolutions.times!.status).toBe("unresolved");
    expect(d.notes.some((n) => n.field === "times" && /la somma la proponiamo soltanto/.test(n.message))).toBe(true);
    // The phases at zero too: there is no sum to propose.
    const none = buildDraft({ ...extracted(), prepTime: "PT0M", cookTime: "PT0M", totalTime: "PT0M" });
    expect(none.recipe.times.totalMinutes).toBeNull();
    expect(none.notes.some((n) => /la somma la proponiamo soltanto/.test(n.message))).toBe(false);
    // Reading it better is our doing, not a change of the source.
    expect(d.sourceContentHash).not.toBe(buildDraft(extracted()).sourceContentHash);
  });

  it("gives the same hash for the same content and a different one when it changes", () => {
    expect(buildDraft(extracted()).sourceContentHash).toBe(buildDraft(extracted()).sourceContentHash);
    expect(buildDraft({ ...extracted(), title: "Altro" }).sourceContentHash).not.toBe(buildDraft(extracted()).sourceContentHash);
  });

  it("warns when nothing usable was found instead of inventing", () => {
    const d = buildDraft({ ...extracted(), ingredients: [], steps: [], title: null });
    expect(d.recipe.ingredients).toEqual([]);
    expect(d.notes.filter((n) => n.level === "warning").map((n) => n.field)).toEqual(expect.arrayContaining(["title", "ingredients", "steps"]));
  });
});

describe("the address a page declares for its recipe", () => {
  it("is not the word «True» some sites write in mainEntityOfPage", () => {
    const r = extractRecipeFromPage(page({ "@type": "Recipe", name: "Torta", mainEntityOfPage: "True" }), "text/html", BASE);
    expect(r).toMatchObject({ kind: "ok", canonicalCandidates: [BASE.href] });
  });
});

describe("text helpers", () => {
  it("decodes entities, including numeric ones, and refuses invalid code points", () => {
    expect(decodeEntities("Caff&egrave; &#8211; &#x2019;&amp;&#0;")).toBe("Caffè – ’&�");
  });
  it("turns HTML into plain lines without executing anything", () => {
    expect(htmlToText("<p>Uno</p><script>alert(1)</script><p>Due&nbsp;tre</p>")).toBe("Uno\nDue tre");
  });
  it("normalizes page URLs: host case, fragment, default port, tracking parameters", () => {
    expect(normalizePageUrl("https://Ricette.Example.it:443/A.html?utm_source=x&id=3&fbclid=y#top")).toBe("https://ricette.example.it/A.html?id=3");
  });
});
