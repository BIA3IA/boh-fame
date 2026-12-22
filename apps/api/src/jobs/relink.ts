import { type Database, relinkProducts, relinkRecipeLines } from "@boh/db";
import type { Config } from "../config.ts";
import type { Logger } from "../log.ts";
import type { JobHandler } from "./worker.ts";

/**
 * The daily re-reading of saved lines (docs/algoritmi/alimenti.md §6.8, §10 step 8) and of the loaded
 * products (docs/algoritmi/prodotti.md §5), when the catalogue grew or a synonym came. Idempotent:
 * a second run finds nothing more to change. Logged with counts only: no ids, names or text.
 */
export const RELINK_JOB = "catalog.relink";

export function relinkHandler(deps: { db: Database; config: Pick<Config, "CATALOG_RELINK">; now?: () => Date; log?: Logger }): JobHandler {
  return {
    async run(job) {
      const mode = deps.config.CATALOG_RELINK;
      if (mode === "off") {
        deps.log?.info("relink_skipped", { jobId: job.id, reason: "disabled" });
        return { kind: "done" };
      }
      const apply = mode === "apply";
      let started = performance.now();
      const counts = await relinkRecipeLines(deps.db, { apply, now: deps.now?.() ?? new Date() });
      deps.log?.info("relink", { jobId: job.id, mode, ...counts, ms: Math.round(performance.now() - started) });
      started = performance.now();
      const products = await relinkProducts(deps.db, { apply });
      deps.log?.info("relink_products", { jobId: job.id, mode, ...products, ms: Math.round(performance.now() - started) });
      return { kind: "done" };
    },
  };
}
