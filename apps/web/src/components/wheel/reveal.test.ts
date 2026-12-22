import { describe, expect, it } from "vitest";
import { scrollAmount } from "./reveal.ts";

// A drawer: its sticky header takes the first 56 px, its foot none. The band is what is left to read.
const band = { top: 56, bottom: 700 };

describe("scrollAmount", () => {
  it("does not move when the result is already in view", () => {
    expect(scrollAmount(band, 80, 650)).toBe(0);
  });

  it("scrolls just enough to show the result", () => {
    expect(scrollAmount(band, 300, 760)).toBe(60);
  });

  it("never takes the top of the wheel out of view for the result", () => {
    // The result is 400 px below the band, but the wheel's top is only 100 px from its edge.
    expect(scrollAmount(band, 164, 1100)).toBe(100);
    // 1440x900 with four options: the wheel and its result do not both fit, the wheel wins.
    expect(scrollAmount({ top: 56, bottom: 900 }, 80, 1300)).toBe(16);
  });

  it("scrolls back up when the pointer is under the header", () => {
    // 320x640 with four options: the tip of the pointer ended slightly under the sticky header.
    expect(scrollAmount({ top: 56, bottom: 600 }, 40, 580)).toBe(-24);
  });
});
