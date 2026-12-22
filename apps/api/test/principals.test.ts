import type { Database } from "@boh/db";
import { describe, expect, it } from "vitest";
import { erasePerson } from "../src/principals.ts";

/** The deletion that crosses someone writing (issue #127): the tries don't all fall in the same moment. */
describe("erasePerson", () => {
  const crossing = (times: number) => {
    const at: number[] = [];
    const db = {
      transaction: async () => {
        at.push(performance.now());
        if (at.length <= times) throw Object.assign(new Error("deadlock"), { code: "40P01" });
        return 1;
      },
    } as unknown as Database;
    return { db, at };
  };
  const id = "00000000-0000-4000-8000-000000000001";

  it("waits a little, never the same, before trying again", async () => {
    const gaps: number[] = [];
    for (let i = 0; i < 4; i++) {
      const { db, at } = crossing(2);
      expect(await erasePerson(db, id)).toBe(1);
      gaps.push(at[1]! - at[0]!, at[2]! - at[1]!);
    }
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(15);
    expect(new Set(gaps.map((g) => Math.round(g))).size).toBeGreaterThan(1);
  });

  it("gives up after three, and at once for any other error", async () => {
    const { db, at } = crossing(9);
    await expect(erasePerson(db, id)).rejects.toThrow("deadlock");
    expect(at).toHaveLength(3);
    let tries = 0;
    const broken = { transaction: async () => { tries++; throw new Error("altro"); } } as unknown as Database;
    await expect(erasePerson(broken, id)).rejects.toThrow("altro");
    expect(tries).toBe(1);
  });
});
