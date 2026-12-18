import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPriceProvider, ProviderUnavailableError } from "../src/providers/registry.ts";
import { Client, createTestContext } from "./harness.ts";

describe("demo data isolation (AC-53)", () => {
  let demo: Awaited<ReturnType<typeof createTestContext>>;
  let prod: Awaited<ReturnType<typeof createTestContext>>;
  beforeAll(async () => {
    [demo, prod] = await Promise.all([createTestContext({ demoMode: true }), createTestContext({ demoMode: false })]);
  });
  afterAll(async () => {
    await Promise.all([demo?.dispose(), prod?.dispose()]);
  });

  it("exposes demo contexts, labelled, only in demo mode", async () => {
    const inDemo = await new Client(demo.app).req("GET", "/sales-contexts");
    expect(inDemo.json.items.length).toBe(2);
    expect(inDemo.json.items.every((i: { dataMode: string }) => i.dataMode === "demo")).toBe(true);
    expect((await new Client(demo.app).req("GET", "/meta")).json.demoMode).toBe(true);

    const inProd = await new Client(prod.app).req("GET", "/sales-contexts");
    expect(inProd.json.items).toEqual([]);
    expect((await new Client(prod.app).req("GET", "/meta")).json.demoMode).toBe(false);
  });

  it("hides the demo price provider from the registry outside demo mode", async () => {
    const reg = await new Client(prod.app).req("GET", "/sources");
    expect(reg.json.priceProviders.map((p: { key: string }) => p.key)).not.toContain("demo");
    const regDemo = await new Client(demo.app).req("GET", "/sources");
    expect(regDemo.json.priceProviders.find((p: { key: string }) => p.key === "demo").isDemo).toBe(true);
  });

  it("refuses to hand out the demo provider when DEMO_MODE is false", () => {
    expect(() => getPriceProvider("demo", { DEMO_MODE: false })).toThrow(ProviderUnavailableError);
    expect(getPriceProvider("demo", { DEMO_MODE: true }).isDemo).toBe(true);
  });

  it("enables GialloZafferano for public imports with linked photos and AI off, as decided in docs/sources.md", async () => {
    const reg = await new Client(prod.app).req("GET", "/sources");
    const gz = reg.json.recipeSources.find((s: { key: string }) => s.key === "giallozafferano");
    expect(gz.status).toBe("enabled");
    expect(gz.permissions).toEqual({
      fetchAllowed: true,
      storePrivateAllowed: true,
      publishMetadataAllowed: true,
      publishInstructionsAllowed: true,
      publishImagesAllowed: true,
      sendToAIAllowed: false,
    });
    expect(gz.rightsReference).toBe("docs/sources.md#giallozafferano");
  });

  it("filters sales contexts by city or name", async () => {
    const c = new Client(demo.app);
    expect((await c.req("GET", "/sales-contexts?q=Alfa")).json.items).toHaveLength(1);
    expect((await c.req("GET", "/sales-contexts?q=Borgo")).json.items).toHaveLength(2);
    expect((await c.req("GET", "/sales-contexts?q=%25")).json.items).toHaveLength(0);
  });
});
