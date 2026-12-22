import type { ImportItem } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { outcomeOf, pastedLines, reportCounts, splitLinks } from "./importReport.ts";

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
});
