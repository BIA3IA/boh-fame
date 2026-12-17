import type { AdapterResult, PriceProvider, Provenance, ProviderLocation, ProviderObservation } from "./types.ts";

/**
 * Synthetic price provider for development and demo deploys (spec §3.1).
 * Its contexts, products and prices are seeded in the database
 * (packages/db/src/seed/demo.ts) and always labelled "demo"; it never fetches.
 */
export class DemoPriceProvider implements PriceProvider {
  readonly key = "demo";
  readonly version = "1";
  readonly isDemo = true;

  capabilities() {
    return ["contexts", "observations"] as const;
  }

  private provenance(): Provenance {
    return { providerKey: this.key, adapterVersion: this.version, fetchedAt: new Date().toISOString(), sourceUrl: null };
  }

  async listContexts(): Promise<AdapterResult<ProviderLocation[]>> {
    return { status: "unsupported", data: null, provenance: this.provenance(), limits: ["Dati sintetici già nel database: non c'è niente da scaricare."] };
  }

  async observations(): Promise<AdapterResult<ProviderObservation[]>> {
    return { status: "unsupported", data: null, provenance: this.provenance(), limits: ["Dati sintetici già nel database: non c'è niente da scaricare."] };
  }
}
