// Local stand-in for a recipe site during E2E runs. The API is started with
// IMPORT_TEST_UPSTREAM pointing here: it validates the original https address,
// then this server answers on the same path. Synthetic content only.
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

const pages = {
  "/E2E-Pasta-al-pomodoro.html": `<!doctype html><html lang="it"><head><title>Pasta</title><link rel="canonical" href="https://ricette.giallozafferano.it/E2E-Pasta-al-pomodoro.html"><script type="application/ld+json">${JSON.stringify(recipe)}</script></head><body><h1>Pasta</h1></body></html>`,
};

// TikTok stand-ins: a share short link that redirects to a video, and the
// public oEmbed answer for it (only the caption, the author and the embed).
const TIKTOK_VIDEO = "https://www.tiktok.com/@cuoca.e2e/video/7300000000000000042";
const tiktokRedirects = { "/ZSE2Etest/": TIKTOK_VIDEO };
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
  if (host === "vm.tiktok.com" && tiktokRedirects[path]) {
    res.writeHead(301, { location: tiktokRedirects[path] }).end();
    return true;
  }
  if (host === "www.tiktok.com" && path === "/oembed") {
    const target = new URLSearchParams(query).get("url");
    if (target === TIKTOK_VIDEO) res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(tiktokOEmbed));
    else res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ code: 400, message: "Something went wrong" }));
    return true;
  }
  return false;
}

http
  .createServer((req, res) => {
    const [path, query = ""] = (req.url ?? "/").split("?");
    if (path === "/health") {
      res.writeHead(200, { "content-type": "text/plain" }).end("ok");
      return;
    }
    if (tiktok(req, res, String(req.headers["x-original-host"] ?? ""), path, query)) return;
    const body = pages[path];
    if (!body) {
      res.writeHead(404, { "content-type": "text/html; charset=utf-8" }).end("<h1>Non trovata</h1>");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
  })
  .listen(port, "127.0.0.1");
