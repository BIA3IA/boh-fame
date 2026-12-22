// Local stand-in for a recipe site during E2E runs. The API is started with
// IMPORT_TEST_UPSTREAM pointing here: it validates the original https address,
// then this server answers on the same path. Synthetic content only.
import { readFileSync } from "node:fs";
import http from "node:http";

const port = Number(process.env.E2E_FIXTURE_PORT ?? 4174);

const recipe = {
  "@context": "https://schema.org",
  "@graph": [
    { "@type": "WebSite", name: "Sito finto" },
    {
      "@type": "Recipe",
      name: "Pasta al pomodoro E2E",
      description: "Una ricetta sintetica per i test.",
      author: { "@type": "Person", name: "Autrice E2E" },
      recipeYield: "4 persone",
      prepTime: "PT10M",
      cookTime: "PT15M",
      recipeCategory: "Primi piatti",
      recipeIngredient: ["320 g di spaghetti", "400 g di passata di pomodoro", "1 spicchio d'aglio", "basilico q.b.", "sale q.b."],
      recipeInstructions: [
        { "@type": "HowToSection", name: "Il sugo", itemListElement: [{ "@type": "HowToStep", text: "Scaldate l'aglio nell'olio." }, { "@type": "HowToStep", text: "Aggiungete la passata e cuocete 10 minuti." }] },
        { "@type": "HowToSection", name: "La pasta", itemListElement: [{ "@type": "HowToStep", text: "Cuocete gli spaghetti e conditeli con il sugo." }] },
      ],
    },
  ],
};

// Saved imports are public and one per page (docs/decisions.md, 18/12/2026): a run that imports
// the same page as an earlier run on the same database would find it «già nel catalogo». So
// any /E2E-Pasta-al-pomodoro*.html answers with the same recipe and its own canonical address.
const recipePage = (path) =>
  `<!doctype html><html lang="it"><head><title>Pasta</title><link rel="canonical" href="https://ricette.giallozafferano.it${path}"><script type="application/ld+json">${JSON.stringify(recipe)}</script></head><body><h1>Pasta</h1></body></html>`;
// A page with the recipe only in microdata (docs/algoritmi/import.md §3.1, step 2), and an
// article with only a title and an image in its metadata (step 5): each run asks for its own path.
const microdataPage = (path) => `<!doctype html><html lang="it"><head><title>Frittata</title><link rel="canonical" href="https://ricette.giallozafferano.it${path}"></head><body>
<article itemscope itemtype="https://schema.org/Recipe"><h1 itemprop="name">Frittata E2E</h1>
<span itemprop="author" itemscope itemtype="https://schema.org/Person"><span itemprop="name">Autore Microdata E2E</span></span>
<meta itemprop="recipeCategory" content="Secondi piatti"><p>Per <span itemprop="recipeYield">2 persone</span></p>
<ul><li itemprop="recipeIngredient">4 uova</li><li itemprop="recipeIngredient">40 g di parmigiano grattugiato</li></ul>
<ol><li itemprop="recipeInstructions">Sbattete le uova con il parmigiano.</li><li itemprop="recipeInstructions">Cuocete in padella 8 minuti.</li></ol>
</article></body></html>`;
const titleOnlyPage = (path) => `<!doctype html><html lang="it"><head><title>Sito finto</title>
<meta property="og:title" content="Gnocchi di zucca E2E"><meta property="og:image" content="https://img.example.it/gnocchi-e2e.jpg">
<link rel="canonical" href="https://ricette.giallozafferano.it${path}"></head><body><p>Un articolo senza ricetta.</p></body></html>`;
// A blog on any other site («Altri siti»), with the recipe only in its text: the AI reads it
// (docs/algoritmi/import.md §3.2). The fake provider below answers for this page only.
const BLOG = "https://cucina-e2e.example.com";
const blogPage = (path) => `<!doctype html><html lang="it"><head><title>Crostata di mele E2E</title>
<meta property="og:title" content="Crostata di mele E2E"><link rel="canonical" href="${BLOG}${path}"></head><body>
<nav>Home Ricette Contatti</nav><main><h1>Crostata di mele E2E</h1><p>Per 6 persone, in 55 minuti.</p>
<p>Servono 300 g di farina, 150 g di burro, 3 mele e un pizzico di sale.</p>
<p>Impastate farina, burro e sale. Coprite con le mele a fette e cuocete a 180 gradi.</p></main></body></html>`;
const blogAnswer = {
  isRecipe: true,
  title: "Crostata di mele E2E",
  servings: 6,
  totalMinutes: 55,
  ingredients: ["300 g di farina", "150 g di burro", "3 mele", "1 pizzico di sale"].map((text) => ({ section: null, text })),
  steps: ["Impastate farina, burro e sale.", "Coprite con le mele a fette e cuocete a 180 gradi."].map((text) => ({ section: null, text })),
};
const pageFor = (path) =>
  /^\/E2E-Pasta-al-pomodoro[\w-]*\.html$/.test(path)
    ? recipePage(path)
    : /^\/E2E-Frittata-microdata[\w-]*\.html$/.test(path)
      ? microdataPage(path)
      : /^\/E2E-Solo-titolo[\w-]*\.html$/.test(path)
        ? titleOnlyPage(path)
        : /^\/E2E-Crostata-nel-testo[\w-]*\.html$/.test(path)
          ? blogPage(path)
          : undefined;

// TikTok stand-ins: a share short link that redirects to a video, and the
// public oEmbed answer for it (only the caption, the author and the embed).
// /ZSE2E<digits>/ leads to a video of its own, so each run can import a new one;
// /ZSE2EV<digits>/ to one whose caption says only «la ricetta è nel video»
// (the voice of the video: tests/e2e/tiktok-voice.spec.ts).
const TIKTOK_VIDEO = "https://www.tiktok.com/@cuoca.e2e/video/7300000000000000042";
const tiktokRedirect = (path) => {
  if (path === "/ZSE2Etest/") return TIKTOK_VIDEO;
  const v = /^\/ZSE2EV(\d{1,12})\/$/.exec(path);
  if (v) return `https://www.tiktok.com/@cuoca.e2e/video/7301${v[1].padStart(15, "0")}`;
  const m = /^\/ZSE2E(\d{1,12})\/$/.exec(path);
  return m ? `https://www.tiktok.com/@cuoca.e2e/video/7300${m[1].padStart(15, "0")}` : undefined;
};
const isE2EVideo = (url) => /^https:\/\/www\.tiktok\.com\/@cuoca\.e2e\/video\/730[01]\d{15}$/.test(url ?? "");
const SPOKEN_CAPTION = "Pasta al limone 🍋 la ricetta è tutta nel video!\n\n#ricetta #primi";
const tiktokOEmbed = {
  version: "1.0",
  type: "video",
  title:
    "Crema al caffè in 5 minuti ☕️\nPer 4 persone\n\nIngredienti:\n- 200 ml di panna fresca\n- 2 cucchiai di caffè solubile\n- 3 cucchiai di zucchero\n\nProcedimento:\n1️⃣ Montate tutto con le fruste.\n2️⃣ Servite subito con una spolverata di cacao.\n\n#ricetta #dolci",
  author_url: "https://www.tiktok.com/@cuoca.e2e",
  author_name: "Cuoca E2E",
  author_unique_id: "cuoca.e2e",
  provider_name: "TikTok",
  provider_url: "https://www.tiktok.com",
  html: '<blockquote class="tiktok-embed"></blockquote>',
  embed_product_id: "7300000000000000042",
  embed_type: "video",
};

function tiktok(req, res, host, path, query) {
  if (host === "vm.tiktok.com" && tiktokRedirect(path)) {
    res.writeHead(301, { location: tiktokRedirect(path) }).end();
    return true;
  }
  if (host === "www.tiktok.com" && path === "/oembed") {
    const target = new URLSearchParams(query).get("url");
    if (isE2EVideo(target)) res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({ ...tiktokOEmbed, ...(target.includes("/video/7301") ? { title: SPOKEN_CAPTION } : {}), embed_product_id: target.split("/").pop() }),
      );
    else res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ code: 400, message: "Something went wrong" }));
    return true;
  }
  return false;
}

// OpenStreetMap stand-ins (PLACES_TEST_UPSTREAM): the synthetic answers of the API tests.
// Overpass always lists the shops of the synthetic village; Nominatim knows «Borgo Finto»
// and the CAP 20121, and nothing else.
const osmFixture = (name) => readFileSync(new URL(`../../apps/api/test/fixtures/osm/${name}`, import.meta.url), "utf8");
function osm(res, host, path, query) {
  const params = new URLSearchParams(query);
  if (/overpass|ovp\./.test(host) && path === "/api/interpreter") {
    res.writeHead(200, { "content-type": "application/json" }).end(osmFixture("overpass-borgo.json"));
    return true;
  }
  if (host === "nominatim.openstreetmap.org" && path === "/search") {
    const q = (params.get("q") ?? "").toLowerCase();
    const body = params.get("postalcode") === "20121" ? osmFixture("nominatim-cap.json") : q === "borgo finto" ? osmFixture("nominatim-borgo.json") : "[]";
    res.writeHead(200, { "content-type": "application/json" }).end(body);
    return true;
  }
  return false;
}

// AI provider stand-in (AI_TEST_UPSTREAM): the card of a model for a good key, 401 for any other.
// It writes a recipe only for the blog page above: the captions here are clear enough for the
// rules, or have none in them.
const AI_KEY = "sk-ant-e2e-finta-0123456789-abcd";
function ai(req, res, path) {
  if (!path.startsWith("/v1/")) return false;
  const json = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  const error = (status, type, message) => json(status, { type: "error", error: { type, message } });
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => answer(Buffer.concat(chunks).toString("utf8")));
  const answer = (body) => {
    if (req.headers["x-api-key"] !== AI_KEY && req.headers.authorization !== `Bearer ${AI_KEY}`) error(401, "authentication_error", "invalid key");
    else if (path.startsWith("/v1/models/")) json(200, { type: "model", id: path.split("/").pop(), display_name: "Modello finto", created_at: "2026-01-01T00:00:00Z" });
    else if (body.includes("Crostata di mele E2E"))
      json(200, { id: "msg_e2e", type: "message", role: "assistant", model: "finto", content: [{ type: "text", text: JSON.stringify(blogAnswer) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });
    else error(400, "invalid_request_error", "Your credit balance is too low");
  };
  return true;
}

http
  .createServer((req, res) => {
    const [path, query = ""] = (req.url ?? "/").split("?");
    if (path === "/health") {
      res.writeHead(200, { "content-type": "text/plain" }).end("ok");
      return;
    }
    if (ai(req, res, path)) return;
    if (tiktok(req, res, String(req.headers["x-original-host"] ?? ""), path, query)) return;
    if (osm(res, String(req.headers["x-original-host"] ?? ""), path, query)) return;
    const body = pageFor(path);
    if (!body) {
      res.writeHead(404, { "content-type": "text/html; charset=utf-8" }).end("<h1>Non trovata</h1>");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
  })
  .listen(port, "127.0.0.1");
