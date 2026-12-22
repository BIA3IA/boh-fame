import { describe, expect, it } from "vitest";
import { unmergedLine, type UnmergeEvidence } from "./unmerge.ts";

const line = (over: Partial<UnmergeEvidence> = {}) => unmergedLine({ sourceName: false, targetName: false, before: { source: false, target: false }, ...over });

describe("a line written during a merge, once it is undone (alimenti.md §3.6)", () => {
  it("follows its name", () => {
    expect(line({ sourceName: true })).toBe("source");
    expect(line({ targetName: true })).toBe("target");
    // The name wins over a choice made before the merge.
    expect(line({ sourceName: true, before: { source: false, target: true } })).toBe("source");
  });

  it("then what it named before the merge", () => {
    expect(line({ before: { source: true, target: false } })).toBe("source");
    expect(line({ before: { source: false, target: true } })).toBe("target");
    expect(line({ targetName: true, before: { source: true, target: false } })).toBe("source");
    expect(line({ sourceName: true, targetName: true, before: { source: false, target: true } })).toBe("target");
  });

  it("is unclear with the name of both, and asks the matcher when nothing says it", () => {
    expect(line({ sourceName: true, targetName: true })).toBe("unclear");
    expect(line({ sourceName: true, targetName: true, before: { source: true, target: true } })).toBe("unclear");
    expect(line()).toBe("ask_matcher");
    expect(line({ before: { source: true, target: true } })).toBe("ask_matcher");
  });
});
