import type { Database } from "@boh/db";
import { describe, expect, it } from "vitest";
import { inTransaction } from "../src/transaction.ts";

/** What runs again and what doesn't; on real locks: crossed-writes.test.ts. */
describe("inTransaction", () => {
  const failing = (...errors: object[]) => {
    let tries = 0;
    const db = {
      transaction: async (work: (tx: unknown) => Promise<unknown>) => {
        const error = errors[tries++];
        if (error) throw Object.assign(new Error("dal database"), error);
        return work({});
      },
    } as unknown as Database;
    return { run: () => inTransaction(db, async () => "scritto"), tries: () => tries };
  };

  it.each([
    ["a deadlock", { code: "40P01" }],
    ["two that can't be put in a row", { code: "40001" }],
    ["the same, wrapped by the query builder", { cause: { code: "40P01" } }],
  ])("runs again after %s", async (_name, error) => {
    const { run, tries } = failing(error);
    expect(await run()).toBe("scritto");
    expect(tries()).toBe(2);
  });

  it("three times in all", async () => {
    const crossed = { code: "40P01" };
    const { run, tries } = failing(crossed, crossed, crossed, crossed);
    await expect(run()).rejects.toThrow("dal database");
    expect(tries()).toBe(3);
  });

  it.each([["a duplicate", { code: "23505" }], ["a connection that closed, maybe after the commit", { code: "CONNECTION_CLOSED" }], ["a refusal of ours", { status: 409, code: "VERSION_CONFLICT" }]])("not after %s", async (_name, error) => {
    const { run, tries } = failing(error);
    await expect(run()).rejects.toThrow("dal database");
    expect(tries()).toBe(1);
  });
});
