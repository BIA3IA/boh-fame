import { QuoteRequest } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { Quote } from "@boh/contracts";
import { notFound } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { evaluateRecipes, storeQuote } from "../pricing/quote-service.ts";
import { enforceLimit, LIMITS } from "../security/rate-limit.ts";
import { accountIdOf, requireAccount, requireSession } from "../security/session.ts";
import { loadContextForSession } from "../pricing/visibility.ts";

export const quoteRoutes = new Hono<AppEnv>()
  /**
   * New immutable quote (spec §12.11, §20.6). A partial quote is a normal
   * 200-class answer with its coverages, never a 500 (spec §20.1).
   */
  .post("/quotes", async (c) => {
    const session = requireSession(c);
    enforceLimit(c, LIMITS.quotes);
    const body = await jsonBody(c, QuoteRequest);
    const { db, config } = c.get("deps");
    // Open with public stores; a pantry or a private store needs an account.
    if (body.pantryId) requireAccount(c);
    if (!(await loadContextForSession(db, config, body.salesContextId, session))) throw notFound();
    const now = c.get("deps").now?.() ?? new Date();
    const evaluation = await evaluateRecipes(db, config, accountIdOf(c), body, now);
    const quote = await storeQuote(db, session.principalId, evaluation, now);
    c.header("Cache-Control", "private, no-store");
    return c.json(quote, 201);
  })
  .get("/quotes/:id", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const [row] = await c
      .get("deps")
      .db.select({ output: s.quotes.outputSnapshot })
      .from(s.quotes)
      .where(and(eq(s.quotes.id, id), eq(s.quotes.ownerPrincipalId, session.principalId)));
    if (!row) throw notFound();
    c.header("Cache-Control", "private, no-store");
    return c.json(row.output as Quote);
  });
