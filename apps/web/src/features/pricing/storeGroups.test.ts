import type { SalesContext } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { chainOf, freshLabel, fullerThan, fullName, groupStores, nameInChain, priceLevel, richestOf } from "./storeGroups.ts";

const store = (storeName: string, pricedProducts: number, over: Partial<SalesContext> = {}): SalesContext =>
  ({
    id: storeName,
    retailerName: null,
    storeName,
    address: null,
    city: null,
    area: null,
    channel: "physical",
    scope: "public",
    dataMode: "provider",
    coverage: { pricedProducts, lastObservedAt: "2026-12-23T10:00:00.000Z" },
    ...over,
  }) as SalesContext;

const names = (stores: SalesContext[]) => stores.map((s) => s.storeName);

describe("stores by chain", () => {
  const uploaded = store("Esselunga Borgo Finto", 825);
  const online = store("Esselunga online, prezzi indicativi", 2983, { channel: "online", retailerName: "Esselunga" });
  const mine = store("Esselunga", 2983, { retailerName: "Esselunga", address: "Via Finta 1", scope: "private" });
  const alone = store("Bottega di prova", 1200);

  it("puts the entries of a chain together, the ones with most prices first", () => {
    const groups = groupStores([uploaded, alone, online, mine]);
    expect(groups.map((g) => g.chain)).toEqual(["Esselunga", null]);
    // As many prices: the shop comes before the site.
    expect(names(groups[0]!.stores)).toEqual(["Esselunga", "Esselunga online, prezzi indicativi", "Esselunga Borgo Finto"]);
  });

  it("two stores of no chain stay apart, even with the same name", () => {
    expect(groupStores([store("Emporio", 1), { ...store("Emporio", 2), id: "altro" }])).toHaveLength(2);
  });

  it("knows the chain from the name when nothing else says it", () => {
    expect(chainOf(uploaded)).toBe("Esselunga");
    expect(chainOf(alone)).toBeNull();
    expect(chainOf(store("Uno", 1, { retailerName: "Catena Finta" }))).toBe("Catena Finta");
  });

  it("says what tells one from the others", () => {
    expect(nameInChain(uploaded, "Esselunga")).toBe("Borgo Finto");
    expect(nameInChain(online, "Esselunga")).toBe("Online");
    expect(nameInChain(mine, "Esselunga")).toBe("Via Finta 1");
    expect(nameInChain(store("Esselunga", 1), "Esselunga")).toBe("Esselunga");
    expect(nameInChain(store("Mercato Alfa", 1), "Catena Finta")).toBe("Mercato Alfa");
    expect(fullName(mine)).toBe("Esselunga, Via Finta 1");
    expect(fullName(store("Esselunga", 1))).toBe("Esselunga");
  });

  it("one is the most complete only when it knows more than every other", () => {
    expect(richestOf(groupStores([uploaded, online])[0]!)).toBe(online);
    expect(richestOf(groupStores([mine, online])[0]!)).toBeNull();
    expect(richestOf(groupStores([alone])[0]!)).toBeNull();
  });

  it("points to a fuller store of the same chain, never to one of another chain or a demo one", () => {
    expect(fullerThan(uploaded, [uploaded, alone, online])).toBe(online);
    expect(fullerThan(online, [uploaded, online, mine])).toBeNull();
    expect(fullerThan(alone, [online])).toBeNull();
    expect(fullerThan(uploaded, [{ ...online, dataMode: "demo" }])).toBeNull();
    // A few more prices of the same kind of list change nothing.
    expect(fullerThan(uploaded, [store("Esselunga Villa Finta", 900)])).toBeNull();
  });
});

describe("the prices of a store in words", () => {
  it("has four steps", () => {
    expect([0, 1, 199, 200, 999, 1000].map((n) => priceLevel(store("x", n)))).toEqual([0, 1, 1, 2, 2, 3]);
    expect(priceLevel(store("x", 0, { coverage: undefined }))).toBe(0);
  });

  it("says when they were last seen, by the day in Italy", () => {
    const seen = (now: string) => freshLabel(store("x", 5), new Date(now));
    expect(seen("2026-12-23T22:59:00.000Z")).toBe("Aggiornato oggi");
    expect(seen("2026-12-23T23:01:00.000Z")).toBe("Aggiornato ieri");
    expect(seen("2026-12-28T12:00:00.000Z")).toBe("Aggiornato 5 giorni fa");
    expect(seen("2027-02-01T12:00:00.000Z")).toBe("Aggiornato il 23\u00a0dic\u00a02026");
    expect(freshLabel(store("x", 0))).toBeNull();
    expect(freshLabel(store("x", 5, { coverage: { pricedProducts: 5, lastObservedAt: null } }))).toBeNull();
  });
});
