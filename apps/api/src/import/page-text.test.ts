import { describe, expect, it } from "vitest";
import { MAX_PAGE_TEXT, pageText } from "./page-text.ts";

/** Synthetic pages only. */
const RECIPE = "<h1>Torta di prova</h1><p>Per 4 persone, pronta in 50 minuti.</p><ul><li>200 g di farina</li><li>3 uova</li></ul><ol><li>Mescolate farina e uova con cura.</li><li>Infornate a 180 gradi e aspettate che la torta sia dorata, poi lasciatela raffreddare.</li></ol>";
const around = (main: string) =>
  `<html><head><title>Titolo della scheda</title><style>.x{}</style></head><body><header>Logo del sito</header><nav>Menu di prova</nav>${main}<aside>Altre ricette</aside><footer>Chi siamo</footer></body></html>`;

describe("the text of a page for the AI", () => {
  it("is what one reads in the main part, on its own lines, without markup", () => {
    const text = pageText(around(`<main>${RECIPE}</main>`))!;
    expect(text.split("\n").slice(0, 4)).toEqual(["Torta di prova", "Per 4 persone, pronta in 50 minuti.", "200 g di farina", "3 uova"]);
    expect(text).not.toMatch(/[<>]|Logo|Menu|Altre ricette|Chi siamo|scheda/);
  });

  it("leaves out scripts, comments, images, what the page hides and what readers wrote", () => {
    const no = [
      "<script>var x = 'NO'</script>",
      "<style>NO</style>",
      "<!-- NO -->",
      '<img src="/x.jpg" alt="NO">',
      "<p hidden>NO</p>",
      '<p aria-hidden="true">NO</p>',
      '<div style="color:red; display: none">NO<p>NO</p></div>',
      '<span class="sr-only">NO</span>',
      "<template>NO</template>",
      "<noscript>NO</noscript>",
      '<section id="comments"><p>NO</p></section>',
      '<div class="post comment-list">NO</div>',
      "<form><label>NO</label><input></form>",
      "<button>NO</button>",
    ];
    for (const part of no) expect(pageText(around(`<main>${RECIPE}${part}</main>`)), part).not.toMatch(/NO/);
  });

  it("keeps an aside and a header inside the article, where ingredients and times often are", () => {
    const text = pageText(around(`<article><header>In 50 minuti</header><aside>Zucchero a velo</aside>${RECIPE}</article>`));
    expect(text).toMatch(/In 50 minuti[\s\S]*Zucchero a velo/);
  });

  it("without a main or an article reads the page, and an empty main does not count", () => {
    expect(pageText(around(`<div>${RECIPE}</div>`))).toContain("200 g di farina");
    expect(pageText(around(`<main></main><div>${RECIPE}</div>`))).toContain("200 g di farina");
  });

  it("is at most 12,000 characters, never half an emoji, and nothing when there is too little", () => {
    const long = pageText(`<main>a${"🍋".repeat(MAX_PAGE_TEXT)}</main>`)!;
    expect(long.length).toBe(MAX_PAGE_TEXT - 1);
    expect(long.endsWith("🍋")).toBe(true);
    expect(pageText(around("<main><p>Torta</p></main>"))).toBeNull();
    expect(pageText("")).toBeNull();
  });

  it("decodes entities, and drops characters nobody sees", () => {
    expect(pageText(`<main>${RECIPE}<p>Caff&egrave; &lt;b&gt; zuc\u200bchero</p></main>`)).toContain("Caffè <b> zucchero");
  });

  it("keeps apart the numbers and words that only the page's style separates", () => {
    const of = (html: string) => pageText(`<main>${RECIPE}<p>Fine</p>${html}</main>`)!.split("Fine\n")[1];
    expect(of("<div><span>4</span><span>30 min</span></div>")).toBe("4 30 min");
    expect(of("<p>1<sup>1</sup>/<sub>2</sub> tazza</p>")).toBe("1 1/2 tazza");
    expect(of("<p><span>200</span><span>g</span><span>farina</span></p>")).toBe("200 g farina");
    expect(of("<div>Dosi 4<div>30 min</div></div>")).toBe("Dosi 4 30 min");
    expect(of("<p><b>F</b>arina <i>00</i>, 2<b>,5</b> kg</p>")).toBe("Farina 00, 2,5 kg");
    expect(of("<p><span>1.</span><span>30 g di farina</span></p>")).toBe("1. 30 g di farina");
    expect(of("<p>Dosi 4,<span>30 min</span></p>")).toBe("Dosi 4, 30 min");
    for (const between of ["<svg></svg>", "<button>x</button>", "<span hidden>x</span>"]) expect(of(`<p>4${between}30 min</p>`), between).toBe("4 30 min");
    for (const four of ["4&#8203;", "4</span>\u200b<span>", "&#52;"]) expect(of(`<p><span>${four}</span><span>30 min</span></p>`), four).toBe("4 30 min");
    expect(of("<p>fa<wbr>rina</p>")).toBe("farina");
  });

  it("does not drop the whole page for the name of its layout", () => {
    expect(pageText(`<body class="sidebar"><div>${RECIPE}</div></body>`)).toContain("200 g di farina");
    expect(pageText(`<body><div class="navigation"><main>${RECIPE}</main></div></body>`)).toContain("200 g di farina");
    expect(pageText(`<html class="navigation"><body><div class="sidebar"><article>${RECIPE}</article></div></body></html>`)).toContain("200 g di farina");
  });

  it("takes little time on a page made to be slow", () => {
    const deep = (open: string, close: string) => `${open.repeat(250)}<main>${RECIPE}</main>${"<hr>".repeat(200_000)}${close.repeat(250)}`;
    const start = performance.now();
    pageText(deep('<div class="sidebar">', "</div>"));
    pageText(deep("<form>", "</form>"));
    expect(performance.now() - start).toBeLessThan(4_000);
  });
});
