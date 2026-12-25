import {
  OPERATOR_QUEUE_PAGE,
  OperatorDuplicateDecision,
  OperatorDuplicatesQuery,
  OperatorMergePreviewQuery,
  OperatorMergeRequest,
  OperatorMergesQuery,
  OperatorUnmergeRequest,
  type MergePreview,
  type MergeRefusal,
  type OperatorMergeResponse,
  type OperatorUnmergePreview,
  type OperatorUnmergeResponse,
} from "@boh/contracts";
import { Hono } from "hono";
import { decideDuplicate, loadDuplicates, loadMerges } from "../catalog/duplicates.ts";
import { fingerprintOf, mergeFoods, runMerge, undoMerge } from "../catalog/merge.ts";
import { AppError, notFound } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { now, requireOperator } from "../security/session.ts";

const badQuery = () => new AppError(422, "VALIDATION_FAILED", "Parametri non validi.");

/**
 * Duplicates of the catalogue for the operator (docs/algoritmi/alimenti.md §3.6, §10 step 9b): the
 * suspicious pairs, the merge with its preview, and the undo. A preview is the operation itself,
 * rolled back. Nothing here says whose a proposal is, nor shows anyone's rows: only how many.
 */
export const operatorMergeRoutes = new Hono<AppEnv>()
  .get("/operator/catalog/duplicates", async (c) => {
    requireOperator(c);
    const query = OperatorDuplicatesQuery.safeParse(c.req.query());
    if (!query.success) throw badQuery();
    c.header("Cache-Control", "private, no-store");
    return c.json(await loadDuplicates(c.get("deps").db, { pairs: query.data.pairs ?? OPERATOR_QUEUE_PAGE, distinct: query.data.distinct ?? OPERATOR_QUEUE_PAGE }));
  })
  .put("/operator/catalog/duplicates", async (c) => {
    const session = requireOperator(c);
    const body = await jsonBody(c, OperatorDuplicateDecision);
    const deps = c.get("deps");
    return c.json(await deps.db.transaction((tx) => decideDuplicate(tx, session.principalId, body, now(deps))));
  })
  .get("/operator/catalog/merges", async (c) => {
    const session = requireOperator(c);
    const query = OperatorMergesQuery.safeParse(c.req.query());
    if (!query.success) throw badQuery();
    c.header("Cache-Control", "private, no-store");
    return c.json(await loadMerges(c.get("deps").db, session.principalId, query.data.limit ?? OPERATOR_QUEUE_PAGE));
  })
  .get("/operator/catalog/merges/preview", async (c) => {
    const session = requireOperator(c);
    const query = OperatorMergePreviewQuery.safeParse(c.req.query());
    // An id that isn't one is nobody's, like one that doesn't exist.
    if (!query.success) throw notFound();
    c.header("Cache-Control", "private, no-store");
    let out: MergePreview;
    try {
      const { created, outcome } = await runMerge(c.get("deps").db, true, (tx) => mergeFoods(tx, { id: session.principalId, scope: "catalogue" }, query.data.sourceId, query.data.targetId, null));
      if (!created) throw new AppError(409, "VERSION_CONFLICT", `«${outcome.source.name}» è già unito a «${outcome.target.name}». Ricarica la pagina.`, { retryable: true });
      out = { allowed: true, outcome, fingerprint: fingerprintOf(outcome) };
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== "MERGE_REFUSED") throw error;
      out = { allowed: false, reason: error.extra.details!.reason as MergeRefusal, message: error.message };
    }
    return c.json(out);
  })
  /** Only what the preview showed: 409 if by now it would do something else. Twice is one merge: 201, then 200 with the same answer. */
  .post("/operator/catalog/merges", async (c) => {
    const session = requireOperator(c);
    const body = await jsonBody(c, OperatorMergeRequest);
    const { mergeId, created, outcome } = await runMerge(c.get("deps").db, false, (tx) => mergeFoods(tx, { id: session.principalId, scope: "catalogue" }, body.sourceId, body.targetId, body.fingerprint));
    return c.json({ mergeId, outcome } satisfies OperatorMergeResponse, created ? 201 : 200);
  })
  .get("/operator/catalog/merges/:id/undo", async (c) => {
    const session = requireOperator(c);
    const mergeId = uuidParam(c, "id");
    c.header("Cache-Control", "private, no-store");
    const { outcome } = await runMerge(c.get("deps").db, true, (tx) => undoMerge(tx, { id: session.principalId, scope: "catalogue" }, mergeId, null));
    return c.json({ mergeId, outcome, fingerprint: fingerprintOf(outcome) } satisfies OperatorUnmergePreview);
  })
  .post("/operator/catalog/merges/:id/undo", async (c) => {
    const session = requireOperator(c);
    const mergeId = uuidParam(c, "id");
    const { fingerprint } = await jsonBody(c, OperatorUnmergeRequest);
    const { outcome } = await runMerge(c.get("deps").db, false, (tx) => undoMerge(tx, { id: session.principalId, scope: "catalogue" }, mergeId, fingerprint));
    return c.json({ mergeId, outcome } satisfies OperatorUnmergeResponse);
  });
