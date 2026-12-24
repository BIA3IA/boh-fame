import type { ImportItem } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { draftState, linesToPaste, outcomeOf, pastedLines, reportCounts, rowSource, rowTitle, splitLinks, withoutWaysOut } from "./importReport.ts";

const it_ = (status: ImportItem["status"], errorCode: ImportItem["errorCode"] = null, sourceName: string | null = "GialloZafferano") => ({ status, errorCode, sourceName });

describe("outcomeOf", () => {
  it("calls «non importabile» only a site we do not read or have suspended", () => {
    expect(outcomeOf(it_("failed", "UNSUPPORTED_SOURCE", null))).toBe("notImportable");
    expect(outcomeOf(it_("failed", "SOURCE_DISABLED"))).toBe("notImportable");
    // A TikTok link that is not a video, a page the site refused, an http:// link: that page failed.
    expect(outcomeOf(it_("failed", "UNSUPPORTED_SOURCE", "TikTok"))).toBe("failed");
    expect(outcomeOf(it_("failed", "FETCH_BLOCKED"))).toBe("failed");
    expect(outcomeOf(it_("failed", "FETCH_BLOCKED", null))).toBe("failed");
    expect(outcomeOf(it_("failed", "VALIDATION_FAILED", null))).toBe("notLink");
  });

  it("calls «solo titolo» a page with only title and image (import.md §3.1)", () => {
    expect(outcomeOf(it_("failed", "TITLE_ONLY"))).toBe("titleOnly");
    expect(reportCounts([it_("failed", "TITLE_ONLY"), it_("failed", "TITLE_ONLY"), it_("failed", "PARSE_ERROR")]).parts.map((p) => p.text)).toEqual(["2 solo titolo", "1 non riuscita"]);
  });

  it("tells the three kinds of duplicate apart", () => {
    expect(outcomeOf(it_("duplicate", "DUPLICATE_IN_BATCH"))).toBe("repeated");
    expect(outcomeOf(it_("duplicate", "DUPLICATE_RECIPE"))).toBe("inCatalog");
    expect(outcomeOf(it_("duplicate", "ALREADY_IMPORTED"))).toBe("yours");
  });
});

describe("discarded (import.md §4.3)", () => {
  it("tells a draft discarded from one stopped in the queue", () => {
    expect(outcomeOf(it_("cancelled", "DISCARDED"))).toBe("discarded");
    expect(outcomeOf(it_("cancelled"))).toBe("cancelled");
    expect(reportCounts([it_("ready"), it_("cancelled"), it_("cancelled", "DISCARDED"), it_("cancelled", "DISCARDED")]).parts.map((p) => p.text)).toEqual(["1 pronta", "1 fermata", "2 scartate"]);
  });
});

describe("reportCounts", () => {
  it("writes the first line in order, singular and plural", () => {
    const r = reportCounts([it_("ready"), it_("ready"), it_("queued"), it_("running"), it_("duplicate", "DUPLICATE_IN_BATCH"), it_("failed", "VALIDATION_FAILED", null), it_("failed", "VALIDATION_FAILED", null)]);
    expect(r.total).toBe("7 link");
    expect(r.parts.map((p) => p.text)).toEqual(["2 in coda", "2 pronte", "1 ripetuta", "2 non sono link"]);
  });
});

describe("pasted links", () => {
  it("splits on spaces and where the browser glued two links together", () => {
    expect(splitLinks(" https://a.it/x https://b.it/yhttps://c.it/z\n")).toEqual(["https://a.it/x", "https://b.it/y", "https://c.it/z"]);
  });

  it("keeps one line per link in the box, splitting only lines that hold several links", () => {
    expect(pastedLines("https://a.it/x https://b.it/y\n\n  non è un link  \nhttps://a.it/x\r\n")).toEqual(["https://a.it/x", "https://b.it/y", "non è un link", "https://a.it/x"]);
  });
  it("takes the links out of a message, and leaves alone a line without any", () => {
    expect(linesToPaste("Guarda che buona! https://a.it/x\n\nnon è un link\nhttps://b.it/yhttps://c.it/z")).toEqual(["https://a.it/x", "non è un link", "https://b.it/y", "https://c.it/z"]);
  });
});

describe("a failure taken away (import.md §4.3)", () => {
  it("is neither a draft discarded nor a page stopped", () => {
    expect(outcomeOf(it_("cancelled", "DISMISSED"))).toBe("dismissed");
    expect(reportCounts([it_("cancelled", "DISMISSED"), it_("cancelled", "DISMISSED"), it_("cancelled")]).parts.map((p) => p.text)).toEqual(["1 fermata", "2 tolte"]);
  });
});

describe("what a row is called and where it comes from", () => {
  const title = (url: string, over: { title?: string; bookmarkTitle?: string } = {}) => rowTitle({ url, title: null, bookmarkTitle: null, ...over });

  it("its title, or its bookmark's, before anything the address says", () => {
    expect(title("https://a.it/Pasta-e-ceci.html", { title: "Pasta e ceci della casa" })).toBe("Pasta e ceci della casa");
    expect(title("https://a.it/x", { title: "Pasta", bookmarkTitle: "Pasta della zia" })).toBe("Pasta della zia");
  });

  it("the words of its address, without the page's number", () => {
    expect(title("https://ricette.giallozafferano.it/Parmigiana-di-melanzane.html")).toBe("Parmigiana di melanzane");
    expect(title("https://a.it/ricette/torta-7-vasetti-12345.html")).toBe("Torta 7 vasetti");
    expect(title("https://a.it/caff%C3%A8-freddo/")).toBe("Caffè freddo");
  });

  it("the address when it says nothing by itself, and a line that is no link as it was pasted", () => {
    expect(title("https://vm.tiktok.com/ZN8xk2/")).toBe("vm.tiktok.com/ZN8xk2/");
    expect(title("https://www.a.it/12345.html")).toBe("a.it/12345.html");
    expect(title("https://www.a.it/")).toBe("a.it");
    expect(title("https://a.it/%E0%A4%A")).toBe("a.it/%E0%A4%A");
    expect(title("non è un link")).toBe("non è un link");
    expect(title("https://www.tiktok.com/@cuoca.finta/video/7000000000000000001")).toBe("Video di @cuoca.finta");
  });

  it("the site's name, and who made the video", () => {
    expect(rowSource({ url: "https://ricette.giallozafferano.it/A.html", sourceName: "GialloZafferano", author: "Autrice Finta" })).toEqual(["GialloZafferano"]);
    expect(rowSource({ url: "https://www.tiktok.com/@cuoca.finta/video/7000000000000000001", sourceName: "TikTok" })).toEqual(["TikTok", "@cuoca.finta"]);
    expect(rowSource({ url: "https://vm.tiktok.com/ZN8xk2/", sourceName: "TikTok", author: "@cuoca.finta" })).toEqual(["TikTok", "@cuoca.finta"]);
    expect(rowSource({ url: "https://vm.tiktok.com/ZN8xk2/", sourceName: "TikTok", author: " tiktok " })).toEqual(["TikTok"]);
    expect(rowSource({ url: "https://www.altro-sito.it/x", sourceName: null })).toEqual(["altro-sito.it"]);
    expect(rowSource({ url: "non è un link", sourceName: null })).toEqual([]);
  });
});

describe("draftState", () => {
  const state = (ingredientLines: number | null, ingredientsToConfirm: number | null, updatesExisting = false) => draftState({ ingredientLines, ingredientsToConfirm, updatesExisting });

  it("says what is missing, one or many", () => {
    expect(state(8, 2)).toEqual({ text: "2 ingredienti da confermare", open: true });
    expect(state(8, 1).text).toBe("1 ingrediente da confermare");
    expect(state(0, 0)).toEqual({ text: "Mancano gli ingredienti", open: true });
    expect(state(8, 0)).toEqual({ text: "Ingredienti tutti riconosciuti", open: false });
  });

  it("leaves out the ways out a message ends with, and nothing else", () => {
    expect(withoutWaysOut("Questo sito non è ancora importabile. Puoi salvare il link o inserire una tua ricetta.")).toBe("Questo sito non è ancora importabile.");
    expect(withoutWaysOut("Abbiamo trovato solo titolo e foto: puoi salvarla come segnalibro o scriverla tu.")).toBe("Abbiamo trovato solo titolo e foto.");
    expect(withoutWaysOut("Gli altri siti funzionano, e puoi inserire la ricetta a mano.")).toBe("Gli altri siti funzionano.");
    expect(withoutWaysOut("Il sito non ha risposto in tempo. Riprova tra poco.")).toBe("Il sito non ha risposto in tempo. Riprova tra poco.");
  });

  it("does not claim what it does not know", () => {
    expect(state(null, null)).toEqual({ text: "Pronta da controllare", open: false });
    expect(state(8, 0, true).text).toBe("Ingredienti tutti riconosciuti · aggiorna una ricetta che hai già");
  });
});
