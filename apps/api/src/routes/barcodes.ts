import { BarcodeFoodPut, BarcodeLookupRequest, BarcodeProposalApprove } from "@boh/contracts";
import { parseBarcode } from "@boh/domain";
import { Hono } from "hono";
import { approveBarcodeProposal, listBarcodeProposals, lookupBarcode, notSearched, rememberFood } from "../barcodes/service.ts";
import { AppError, notFound } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody } from "../http/validate.ts";
import { loadContextForSession } from "../pricing/visibility.ts";
import type { OpenFoodFacts } from "../providers/open-food-facts.ts";
import { enforceLimit, LIMITS } from "../security/rate-limit.ts";
import { requireAccount, requireOperator } from "../security/session.ts";

const refuse = (field: string, message: string) => new AppError(422, "VALIDATION_FAILED", message, { fieldErrors: { [field]: [message] } });

/** A code whose food can be remembered: written right, and of something sold in a shop. */
function rememberable(raw: string, format?: Parameters<typeof parseBarcode>[1]) {
  const code = parseBarcode(raw, format);
  if (!code.ok) throw refuse("code", "Questo numero non è un codice a barre: ricontrollalo.");
  if (code.kind === "not_food") throw refuse("code", "Questo codice è di un libro, di una rivista o di un buono: non è un alimento.");
  return code;
}

/**
 * Barcodes (docs/algoritmi/codice-a-barre.md §3–§5, D). For accounts, like pantries and lists. The
 * code is always in the body: the path of a request is logged, its body never.
 */
export function barcodeRoutes(off: OpenFoodFacts) {
  return new Hono<AppEnv>()
    .post("/barcode-lookups", async (c) => {
      const session = requireAccount(c);
      enforceLimit(c, LIMITS.barcodeLookups);
      const body = await jsonBody(c, BarcodeLookupRequest);
      const { db, config, now } = c.get("deps");
      const context = body.salesContextId ? await loadContextForSession(db, config, body.salesContextId, session) : null;
      if (body.salesContextId && !context) throw notFound();
      c.header("Cache-Control", "private, no-store");
      const code = parseBarcode(body.code, body.format);
      if (!code.ok) return c.json(notSearched(body.code, null));
      if (code.kind === "not_food") return c.json(notSearched(code.gtin, "not_food"));
      return c.json(await lookupBarcode({ db, config, off, now: now?.() ?? new Date() }, session.principalId, code, context));
    })
    .put("/barcode-foods", async (c) => {
      const session = requireAccount(c);
      const body = await jsonBody(c, BarcodeFoodPut);
      const { db, config } = c.get("deps");
      const context = body.salesContextId ? await loadContextForSession(db, config, body.salesContextId, session) : null;
      if (body.salesContextId && !context) throw notFound();
      const code = rememberable(body.code, body.format);
      let retailerId: string | null = null;
      if (code.kind === "store_internal") {
        retailerId = context?.retailer?.id ?? null;
        if (!retailerId) throw refuse("salesContextId", "Questo codice lo stampa il negozio: scegli prima il supermercato, se no non possiamo ricordarlo.");
      }
      c.header("Cache-Control", "private, no-store");
      return c.json(await rememberFood({ db, off }, session.principalId, code, retailerId, body));
    })
    .get("/operator/catalog/barcode-proposals", async (c) => {
      requireOperator(c);
      c.header("Cache-Control", "private, no-store");
      return c.json(await listBarcodeProposals(c.get("deps").db));
    })
    .post("/operator/catalog/barcode-proposals/approve", async (c) => {
      const session = requireOperator(c);
      const body = await jsonBody(c, BarcodeProposalApprove);
      return c.json(await approveBarcodeProposal({ db: c.get("deps").db, off }, session.principalId, rememberable(body.code), body.ingredientId));
    });
}
