import { describe, expect, it } from "vitest";
import { authorBeside } from "./attribution.ts";

describe("the author beside the source", () => {
  it("is left out when it is the source itself, whatever the case and the spaces", () => {
    expect(authorBeside("GialloZafferano", "GialloZafferano")).toBeNull();
    expect(authorBeside("GialloZafferano", "  giallozafferano ")).toBeNull();
    expect(authorBeside("GialloZafferano", null)).toBeNull();
    expect(authorBeside("GialloZafferano", " ")).toBeNull();
  });

  it("stays when it is somebody else, also with a name that holds the source's", () => {
    expect(authorBeside("GialloZafferano", " Autrice Finta ")).toBe("Autrice Finta");
    expect(authorBeside("GialloZafferano", "Autrice di GialloZafferano")).toBe("Autrice di GialloZafferano");
  });
});
