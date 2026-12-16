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

http
  .createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/health") {
      res.writeHead(200, { "content-type": "text/plain" }).end("ok");
      return;
    }
    const body = pages[path];
    if (!body) {
      res.writeHead(404, { "content-type": "text/html; charset=utf-8" }).end("<h1>Non trovata</h1>");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
  })
  .listen(port, "127.0.0.1");
