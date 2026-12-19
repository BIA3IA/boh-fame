import type { RecipeStatus } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { gate, isReady, readyOnly } from "./gate.ts";
import { pickSurprise } from "./surprise.ts";
import { surpriseWeight, tasteProfile, type CookedEntry } from "./taste.ts";
import { picksForToday, type RecommendCandidate } from "./today.ts";
import { planWheelFill, type WheelFillCandidate } from "./wheel-fill.ts";

/**
 * Only ready recipes are proposed (docs/algoritmi/consigli.md §4, filter 2): a draft, a recipe to
 * review or an archived one never comes out, not even to fill a page the ready ones leave short,
 * whatever pushes it (a feast, «rifarei», a favourite). Sorprendimi and the rooms apply the same
 * `readyOnly` in their routes (apps/api/test/ready-only.test.ts).
 */

const NOT_READY: readonly RecipeStatus[] = ["draft", "needs_review", "archived"];
// 19/12/2026 at 20:00 in Rome: Natale is near.
const NOW = new Date("2026-12-19T19:00:00Z");
const DAY = "2026-12-19";
const ids = (list: ReadonlyArray<{ id: string }>) => list.map((c) => c.id);
const liked = (recipeId: string): CookedEntry => ({ recipeId, category: null, feedback: "again", cookedAt: new Date("2026-11-20T19:00:00Z") });

describe("readyOnly", () => {
  it("keeps the ready ones, in their order", () => {
    const items = [
      { id: "a", status: "ready" },
      { id: "b", status: "draft" },
      { id: "c", status: "ready" },
      { id: "d", status: "needs_review" },
      { id: "e", status: "archived" },
      { id: "f", status: "ready" },
    ] as const;
    expect(ids(readyOnly(items))).toEqual(["a", "c", "f"]);
    expect(isReady({ status: "ready" })).toBe(true);
    for (const status of NOT_READY) expect(isReady({ status })).toBe(false);
  });
});

describe("the gate: filter 2 before the others", () => {
  it("a recipe that is not ready is no candidate: not proposed, not queued, not to check, not counted as excluded", () => {
    const status = { ok: null, recent: "compatible", check: "unverified", bad: "incompatible" } as const;
    const items = (Object.keys(status) as Array<keyof typeof status>).flatMap((kind) => [
      { id: kind, kind, status: "ready" as RecipeStatus },
      ...NOT_READY.map((s) => ({ id: `${kind}-${s}`, kind, status: s })),
    ]);
    const out = gate(
      items,
      (c) => status[c.kind],
      (c) => c.kind === "recent",
    );
    expect({ propose: ids(out.propose), queued: ids(out.queued), toCheck: ids(out.toCheck), excluded: ids(out.excluded) }).toEqual({
      propose: ["ok"],
      queued: ["recent"],
      toCheck: ["check"],
      excluded: ["bad"],
    });
  });
});

describe("the home (picksForToday)", () => {
  const cand = (id: string, status: RecipeStatus, over: Partial<RecommendCandidate> = {}): RecommendCandidate => ({
    id,
    category: "primi",
    categories: [],
    totalMinutes: null,
    occasions: [],
    produce: [],
    status,
    ...over,
  });
  // Christmas recipes, liked and saved, but not ready: without the filter they would lead every day.
  const pushed = NOT_READY.map((s) => cand(`x-${s}`, s, { occasions: ["natale"], produce: [{ months: [12] }] }));
  const taste = tasteProfile(
    pushed.map((c) => liked(c.id)),
    pushed.map((c) => c.id),
    NOW,
  );

  it("never picks one, even with room on the page", () => {
    const ready = ["a", "b", "c"].map((id) => cand(id, "ready", { category: id === "a" ? "dolci" : "primi" }));
    for (let d = 1; d <= 31; d++) {
      const day = `2026-12-${String(d).padStart(2, "0")}`;
      for (const t of [null, taste]) {
        const picks = picksForToday([...pushed, ...ready], day, `today:${day}:acct`, 9, t);
        expect(ids(picks.map((p) => p.candidate)).sort()).toEqual(["a", "b", "c"]);
      }
    }
  });

  it("answers nothing when nothing is ready", () => {
    expect(picksForToday(pushed, DAY, `today:${DAY}`, 9, taste)).toEqual([]);
  });

  it("the ready ones are drawn as if the others weren't there", () => {
    const ready = Array.from({ length: 12 }, (_, i) => cand(`r${String(i).padStart(2, "0")}`, "ready", { category: ["primi", "secondi", "dolci"][i % 3]! }));
    const mixed = [...ready.slice(0, 4), ...pushed, ...ready.slice(4)];
    for (const seed of ["s1", "s2", "s3"]) expect(picksForToday(mixed, DAY, seed, 9, taste)).toEqual(picksForToday(ready, DAY, seed, 9, taste));
  });
});

describe("the wheel (planWheelFill)", () => {
  const cand = (id: string, status: RecipeStatus, dietary: WheelFillCandidate["dietary"] = null): WheelFillCandidate => ({ id, category: null, categories: [], totalMinutes: null, dietary, status });

  it("never brings one, safe or to check, even when the wheel has empty places", () => {
    const candidates = [cand("a", "ready"), cand("b", "ready", "unverified"), ...NOT_READY.flatMap((s) => [cand(`safe-${s}`, s), cand(`check-${s}`, s, "unverified")])];
    const taste = tasteProfile(
      candidates.map((c) => liked(c.id)),
      candidates.map((c) => c.id),
      NOW,
    );
    for (const t of [null, taste]) {
      const picks = planWheelFill(candidates, 12, "wheel", { taste: t, meal: { meal: "cena", day: DAY } });
      expect(picks.map((p) => [p.candidate.id, p.toCheck])).toEqual([
        ["a", false],
        ["b", true],
      ]);
    }
  });
});

describe("Sorprendimi: `readyOnly` before the draw (routes/search.ts)", () => {
  it("gives the same page as a catalogue without the others", () => {
    const rows = ["a", "b", "c", "d", "e"].flatMap((id, i) => [{ id, category: null, status: "ready" as RecipeStatus }, { id: `${id}-x`, category: null, status: NOT_READY[i % 3]! }]);
    const taste = tasteProfile([], [], NOW);
    const clean = rows.filter((r) => r.status === "ready");
    const page = pickSurprise(readyOnly(rows), "seed", { exclude: [], onScreen: [] }, 12, (c) => surpriseWeight(c, taste));
    expect(ids(page.picked).sort()).toEqual(["a", "b", "c", "d", "e"]);
    expect(page).toEqual(pickSurprise(clean, "seed", { exclude: [], onScreen: [] }, 12, (c) => surpriseWeight(c, taste)));
  });
});
