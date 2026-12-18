import type { Config } from "../config.ts";
import type { SafeFetcher } from "../import/safe-fetch.ts";
import { DemoPriceProvider } from "./demo-prices.ts";
import { EsselungaProvider } from "./esselunga.ts";
import { OpenPricesProvider, type OpenPricesLimits } from "./open-prices.ts";
import type { PriceProvider } from "./types.ts";

export class ProviderUnavailableError extends Error {}

/**
 * The only way to obtain a price provider. With DEMO_MODE=false the demo
 * provider cannot be used, not even as a fallback (spec §24.5, AC-53).
 * Real providers need the shared safe HTTP client (spec §20.8).
 */
export function getPriceProvider(
  key: string,
  config: Pick<Config, "DEMO_MODE">,
  network?: { fetcher: SafeFetcher; limits: OpenPricesLimits & { minIntervalMs?: number }; now?: () => Date },
): PriceProvider {
  switch (key) {
    case "demo":
      if (!config.DEMO_MODE) throw new ProviderUnavailableError("Il provider demo è disattivato fuori dalla modalità demo.");
      return new DemoPriceProvider();
    case "open-prices":
      if (!network) throw new ProviderUnavailableError("Open Prices richiede il client di rete condiviso.");
      return new OpenPricesProvider(network);
    case "esselunga":
      if (!network) throw new ProviderUnavailableError("Esselunga richiede il client di rete condiviso.");
      return new EsselungaProvider(network);
    default:
      throw new ProviderUnavailableError(`Provider prezzi non disponibile: ${key}`);
  }
}
