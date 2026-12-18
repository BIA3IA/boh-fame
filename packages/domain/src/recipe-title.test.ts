import { describe, expect, it } from "vitest";
import { recipeTitleKey } from "./recipe-title.ts";

describe("recipeTitleKey", () => {
  it("ignores case, accents and extra spaces", () => {
    expect(recipeTitleKey("  Pasta  alla NORMA ")).toBe("pasta alla norma");
    expect(recipeTitleKey("Caffè shakerato")).toBe(recipeTitleKey("caffe SHAKERATO"));
    expect(recipeTitleKey("Crème brûlée")).toBe("creme brulee");
  });
  it("keeps different titles different", () => {
    expect(recipeTitleKey("Pasta al pomodoro")).not.toBe(recipeTitleKey("Pasta al pomodoro fresco"));
  });
});
