import type { AdapterResult, PriceProvider, Provenance } from "./types.ts";

/**
 * Synthetic price provider for development and demo deploys (spec §3.1).
 * Observations arrive with the cost engine (M3); until then it only exposes
 * its contexts. Its data is always labelled "demo".
 */
export class DemoPriceProvider implements PriceProvider {
  readonly key = "demo";
  readonly version = "0";
  readonly isDemo = true;

  capabilities() {
    return ["contexts"] as const;
  }

  private provenance(): Provenance {
    return { providerKey: this.key, adapterVersion: this.version, fetchedAt: new Date().toISOString(), sourceUrl: null };
  }

  async listContexts(): Promise<AdapterResult<never[]>> {
    // Demo contexts are seeded in the database (packages/db/src/seed/demo.ts).
    return { status: "ok", data: [], provenance: this.provenance(), limits: ["Dati sintetici: non sono prezzi reali."] };
  }

  async observations(): Promise<AdapterResult<never[]>> {
    return { status: "unsupported", data: null, provenance: this.provenance(), limits: ["Disponibile dal motore dei costi (M3)."] };
  }
}
