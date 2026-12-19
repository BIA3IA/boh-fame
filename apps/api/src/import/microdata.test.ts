import { RecipeInput } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { buildDraft, MICRODATA_ORIGIN } from "./draft.ts";
import { extractRecipeFromPage } from "./jsonld.ts";
import { extractMicrodataRecipes, parseHtml } from "./microdata.ts";
import { readPageMeta } from "./page-meta.ts";

// Synthetic pages written for these tests (docs/algoritmi/import.md §9.1): no third-party content.
const BASE = new URL("https://ricette.example.it/Zuppa-di-prova.html");

const microdataPage = (extra = "") => `<!doctype html>
<html lang="it"><head><title>Zuppa di prova | Sito di prova</title>
<meta property="og:title" content="Zuppa di prova (og)">
<script>var x = "<div itemscope itemtype='https://schema.org/Recipe'>";</script>
</head><body>
<article itemscope itemtype="http://schema.org/Recipe" itemid="https://ricette.example.it/Zuppa-di-prova.html#ricetta">
  <h1 itemprop="name">Zuppa di ceci &amp; rosmarino</h1>
  <link itemprop="url" href="/Zuppa-di-prova.html">
  <img itemprop="image" src="/img/zuppa.jpg" alt="">
  <p itemprop="description">Una zuppa   calda,
     per l'inverno.</p>
  <div itemprop="author" itemscope itemtype="https://schema.org/Person"><span itemprop="name">Cuoca Sintetica</span></div>
  <p>Per <span itemprop="recipeYield">4 persone</span></p>
  <meta itemprop="prepTime" content="PT15M">
  <time itemprop="cookTime" datetime="PT40M">40 minuti</time>
  <meta itemprop="totalTime" content="PT55M">
  <meta itemprop="recipeCategory" content="Primi piatti">
  <meta itemprop="keywords" content="zuppa, ceci, inverno">
  <ul>
    <li itemprop="recipeIngredient">400 g di <b>ceci</b> lessati
    <li itemprop="recipeIngredient">1 rametto di rosmarino
    <li itemprop="recipeIngredient">olio extravergine d'oliva q.b.
  </ul>
  <ol>
    <li itemprop="recipeInstructions" itemscope itemtype="https://schema.org/HowToStep"><span itemprop="text">Scaldate l'olio con il rosmarino.</span></li>
    <li itemprop="recipeInstructions" itemscope itemtype="https://schema.org/HowToStep"><span itemprop="text">Aggiungete i ceci e cuocete 40 minuti.</span></li>
  </ol>
  <!-- <span itemprop="recipeIngredient">commento</span> -->
</article>
${extra}
</body></html>`;

describe("microdata (import.md §3.1, step 2)", () => {
  it("reads a Recipe item into the same shape as JSON-LD, and a valid draft", () => {
    const x = extractRecipeFromPage(microdataPage(), "text/html; charset=utf-8", BASE);
    expect(x.kind).toBe("ok");
    if (x.kind !== "ok") return;
    expect(x.format).toBe("microdata");
    expect(x.recipe).toMatchObject({
      id: "https://ricette.example.it/Zuppa-di-prova.html#ricetta",
      title: "Zuppa di ceci & rosmarino",
      description: "Una zuppa calda, per l'inverno.",
      author: "Cuoca Sintetica",
      imageUrl: "https://ricette.example.it/img/zuppa.jpg",
      url: "https://ricette.example.it/Zuppa-di-prova.html",
      yieldCandidates: ["4 persone"],
      prepTime: "PT15M",
      cookTime: "PT40M",
      totalTime: "PT55M",
      ingredients: ["400 g di ceci lessati", "1 rametto di rosmarino", "olio extravergine d'oliva q.b."],
      steps: [
        { section: null, text: "Scaldate l'olio con il rosmarino." },
        { section: null, text: "Aggiungete i ceci e cuocete 40 minuti." },
      ],
      categories: ["Primi piatti"],
      keywords: ["zuppa", "ceci", "inverno"],
    });
    const draft = buildDraft(x.recipe, MICRODATA_ORIGIN);
    expect(RecipeInput.safeParse(draft.recipe).success).toBe(true);
    expect(draft.recipe.times).toMatchObject({ prepMinutes: 15, cookMinutes: 40, totalMinutes: 55 });
    expect(draft.recipe.categories).toEqual(["primi"]);
    expect(draft.resolutions.title!.method).toBe("microdata:name");
  });

  it("splits instructions written as one block with a list inside", () => {
    const html = `<div itemscope itemtype="https://schema.org/Recipe"><h2 itemprop="name">Pane</h2>
      <span itemprop="recipeIngredient">500 g di farina</span>
      <div itemprop="recipeInstructions"><ol><li>Impastate.</li><li>Lasciate lievitare.<br>Infornate.</li></ol></div></div>`;
    const [node] = extractMicrodataRecipes(html);
    expect(node).toMatchObject({ "@type": "https://schema.org/Recipe", name: "Pane", recipeIngredient: "500 g di farina" });
    const x = extractRecipeFromPage(html, "text/html", BASE);
    expect(x.kind === "ok" && x.recipe.steps.map((s) => s.text)).toEqual(["Impastate.", "Lasciate lievitare.", "Infornate."]);
  });

  it("prefers JSON-LD when the page has both", () => {
    const jsonld = `<script type="application/ld+json">${JSON.stringify({ "@type": "Recipe", name: "Dal JSON-LD", recipeIngredient: ["1 uovo"] })}</script>`;
    const x = extractRecipeFromPage(microdataPage(jsonld), "text/html", BASE);
    expect(x.kind === "ok" && [x.format, x.recipe.title]).toEqual(["jsonld", "Dal JSON-LD"]);
  });

  it("keeps the rule for several recipes: the one whose URL is the page, otherwise MULTIPLE_RECIPES", () => {
    const other = `<aside itemscope itemtype="https://schema.org/Recipe"><span itemprop="name">Altra</span><link itemprop="url" href="https://ricette.example.it/Altra.html"></aside>`;
    const x = extractRecipeFromPage(microdataPage(other), "text/html", BASE);
    expect(x.kind === "ok" && x.recipe.title).toBe("Zuppa di ceci & rosmarino");
    const two = `<div itemscope itemtype="https://schema.org/Recipe"><span itemprop="name">A</span></div><div itemscope itemtype="https://schema.org/Recipe"><span itemprop="name">B</span></div>`;
    expect(extractRecipeFromPage(two, "text/html", BASE)).toEqual({ kind: "multiple", count: 2 });
  });

  it("ignores scripts, comments and non-recipe items; a page without one finds nothing", () => {
    const html = `<html><body><div itemscope itemtype="https://schema.org/Person"><span itemprop="name">Nessuno</span></div>
      <script>document.write('<div itemscope itemtype="https://schema.org/Recipe">')</script><!-- itemscope --></body></html>`;
    expect(extractMicrodataRecipes(html)).toEqual([]);
    expect(extractRecipeFromPage(html, "text/html", BASE)).toEqual({ kind: "none" });
    // A JSON document has no microdata.
    expect(extractRecipeFromPage('{"itemscope": true}', "application/json", BASE)).toEqual({ kind: "none" });
  });

  it("survives hostile markup: very deep nesting, unclosed tags, quotes with >", () => {
    const deep = `${"<div>".repeat(5_000)}<span itemprop="name">x</span>`;
    expect(() => parseHtml(deep)).not.toThrow();
    const html = `<div itemscope itemtype="https://schema.org/Recipe" data-x="a > b"><p><span itemprop="name">Torta <i>morbida</span><p itemprop="recipeIngredient">2 uova`;
    const [node] = extractMicrodataRecipes(html);
    expect(node).toMatchObject({ name: "Torta morbida", recipeIngredient: "2 uova" });
    const nested = `<div itemscope itemtype="https://schema.org/Recipe">${'<div itemprop="author" itemscope itemtype="https://schema.org/Person">'.repeat(40)}`;
    expect(() => extractMicrodataRecipes(nested)).not.toThrow();
  });

  it("reads attributes as browsers do: entities in addresses, apostrophes in unquoted values, a stray <", () => {
    const html = `<div itemscope itemtype="https://schema.org/Recipe" itemid="/Zuppa-di-prova.html?a=1&amp;b=2">
      <p data-nota=l'olio class=x>Nota</p>
      <span itemprop="name">Zuppa</span>
      <img itemprop="image" src="/img/zuppa.jpg?w=800&amp;h=600">
      <span itemprop="recipeIngredient">1 cucchiaio d'olio</span>
      <span itemprop="recipeInstructions">Cuocete in forno a < 180 gradi & servite.</span></div>`;
    const x = extractRecipeFromPage(html, "text/html", BASE);
    expect(x.kind).toBe("ok");
    if (x.kind !== "ok") return;
    expect(x.recipe).toMatchObject({
      id: "/Zuppa-di-prova.html?a=1&b=2",
      title: "Zuppa",
      imageUrl: "https://ricette.example.it/img/zuppa.jpg?w=800&h=600",
      ingredients: ["1 cucchiaio d'olio"],
      steps: [{ section: null, text: "Cuocete in forno a < 180 gradi & servite." }],
    });
  });

  it("takes photo numbers out of the steps, as for JSON-LD pages", () => {
    const html = `<div itemscope itemtype="https://schema.org/Recipe"><span itemprop="name">Risotto</span>
      <span itemprop="recipeIngredient">320 g di riso</span>
      <p itemprop="recipeInstructions">Tritate la cipolla 1 . Fatela appassire.</p>
      <p itemprop="recipeInstructions">Tostate il riso 2 , poi sfumate.</p>
      <p itemprop="recipeInstructions">Mantecate 3 . Servite.</p></div>`;
    const x = extractRecipeFromPage(html, "text/html", BASE);
    expect(x.kind).toBe("ok");
    if (x.kind !== "ok") return;
    expect(buildDraft(x.recipe, MICRODATA_ORIGIN).recipe.steps.map((s) => s.text)).toEqual([
      "Tritate la cipolla. Fatela appassire.",
      "Tostate il riso, poi sfumate.",
      "Mantecate. Servite.",
    ]);
  });

  it("stays linear with many properties and many stray quotes", () => {
    const many = `<div itemscope itemtype="https://schema.org/Recipe"><span itemprop="name">Tante</span>${'<span itemprop="recipeIngredient">1 uovo</span>'.repeat(20_000)}</div>`;
    const t0 = performance.now();
    const [node] = extractMicrodataRecipes(many);
    expect((node!.recipeIngredient as unknown[]).length).toBe(20_000);
    const quotes = `<div itemscope itemtype="https://schema.org/Recipe"><span itemprop="name">Virgolette</span>${"<b title=l'a>x</b> '".repeat(20_000)}</div>`;
    expect(extractMicrodataRecipes(quotes)).toHaveLength(1);
    expect(performance.now() - t0).toBeLessThan(5_000);
  });
});

describe("title and image only (import.md §3.1, step 5)", () => {
  it("prefers og:title and og:image, resolves them on the page, keeps the canonical candidates", () => {
    const html = `<html><head><title>Titolo del tag</title>
      <meta property="og:title" content="Gnocchi alla romana &amp; burro">
      <meta property="og:image" content="//cdn.example.it/gnocchi.jpg">
      <meta property="og:url" content="https://ricette.example.it/Gnocchi.html">
      <link rel="canonical" href="/Gnocchi.html?utm_source=x"></head><body><meta property="og:title" content="Nel corpo"></body></html>`;
    expect(readPageMeta(html, BASE)).toEqual({
      title: "Gnocchi alla romana & burro",
      imageUrl: "https://cdn.example.it/gnocchi.jpg",
      canonicalCandidates: ["https://ricette.example.it/Gnocchi.html?utm_source=x", "https://ricette.example.it/Gnocchi.html"],
    });
  });

  it("falls back on <title>, drops images that are not https, and gives up without a title", () => {
    const html = `<html><head><title>  Torta   di mele &#8211; prova </title><meta name="twitter:image" content="http://img.example.it/t.jpg"></head></html>`;
    expect(readPageMeta(html, BASE)).toEqual({ title: "Torta di mele – prova", imageUrl: null, canonicalCandidates: [] });
    expect(readPageMeta("<html><body>Solo testo</body></html>", BASE)).toBeNull();
    expect(readPageMeta("<html><head><title>   </title></head></html>", BASE)).toBeNull();
    expect(readPageMeta(`<title>${"a".repeat(400)}</title>`, BASE)!.title).toHaveLength(160);
  });

  it("reads tags as a browser does: > inside quotes, nothing from comments, scripts or svg", () => {
    const html = `<html><head>
      <!-- <meta property="og:title" content="Dal commento"> -->
      <script>const s = '<meta property="og:title" content="Dallo script"><body>';</script>
      <meta property="og:title" content="Pasta e ceci > tutto">
      <meta property="og:image" content="https://img.example.it/p.jpg?w=1&amp;h=2">
      </head><body><svg><title>Icona</title></svg></body></html>`;
    expect(readPageMeta(html, BASE)).toEqual({
      title: "Pasta e ceci > tutto",
      imageUrl: "https://img.example.it/p.jpg?w=1&h=2",
      canonicalCandidates: [],
    });
    expect(readPageMeta(`<html><head><script>document.title = "<title>Dallo script</title>"</script></head><body><svg><title>Icona</title></svg></body></html>`, BASE)).toBeNull();
  });
});
