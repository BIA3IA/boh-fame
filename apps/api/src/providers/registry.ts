import type { Config } from "../config.ts";
import { DemoPriceProvider } from "./demo-prices.ts";
import type { PriceProvider } from "./types.ts";

export class ProviderUnavailableError extends Error {}

/**
 * The only way to obtain a price provider. With DEMO_MODE=false the demo
 * provider cannot be used, not even as a fallback (spec §24.5, AC-53).
 */
export function getPriceProvider(key: string, config: Pick<Config, "DEMO_MODE">): PriceProvider {
  switch (key) {
    case "demo":
      if (!config.DEMO_MODE) throw new ProviderUnavailableError("Il provider demo è disattivato fuori dalla modalità demo.");
      return new DemoPriceProvider();
    default:
      throw new ProviderUnavailableError(`Provider prezzi non disponibile: ${key}`);
  }
}
