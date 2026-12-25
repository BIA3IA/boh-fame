import {
  OwnDuplicateDecision,
  OwnMergePreviewQuery,
  OwnMergeRequest,
  OwnUnmergeRequest,
  type MergeRefusal,
  type OwnDuplicateDecisionResponse,
  type OwnFoods,
  type OwnMergePreview,
  type OwnMergeResponse,
  type OwnMerges,
  type OwnUnmergePreview,
  type OwnUnmergeResponse,
} from "@boh/contracts";
import { Hono, type Context } from "hono";
import { decideOwnDuplicate, loadOwnFoods, loadOwnMerges } from "../catalog/duplicates.ts";
import { fingerprintOf, mergeFoods, runMerge, undoMerge, type MergeActor } from "../catalog/merge.ts";
import { AppError, notFound } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidOrMissing, uuidParam } from "../http/validate.ts";
import { enforceLimit, LIMITS } from "../security/rate-limit.ts";
import { now, requireAccount } from "../security/session.ts";

/** Who asks, on their own foods. A preview does the whole merge and takes its locks, so it counts too. */
function asOwner(c: Context<AppEnv>): MergeActor {
  const { principalId } = requireAccount(c);
  enforceLimit(c, LIMITS.ownMerges);
  return { id: principalId, scope: "own" };
}

/**
 * One's own private foods and their duplicates (docs/algoritmi/alimenti.md §3.6): the engine of the
 * operator's merges, on the foods of who asks alone. A public food, one of somebody else, one that never
 * existed and an id that isn't one all answer the same 404.
 */
export const ownFoodRoutes = new Hono<AppEnv>()
  .get("/ingredients/own", async (c) => {
    const { principalId } = requireAccount(c);
    c.header("Cache-Control", "private, no-store");
    return c.json((await loadOwnFoods(c.get("deps").db, principalId)) satisfies OwnFoods);
  })
  .put("/ingredients/own/duplicates", async (c) => {
    const { principalId } = requireAccount(c);
    const body = await jsonBody(c, OwnDuplicateDecision);
    const input = { aId: uuidOrMissing(body.aId), bId: uuidOrMissing(body.bId), decision: body.decision };
    const deps = c.get("deps");
    return c.json((await deps.db.transaction((tx) => decideOwnDuplicate(tx, principalId, input, now(deps)))) satisfies OwnDuplicateDecisionResponse);
  })
  .get("/ingredients/own/merges", async (c) => {
    const { principalId } = requireAccount(c);
    c.header("Cache-Control", "private, no-store");
    return c.json({ items: await loadOwnMerges(c.get("deps").db, principalId) } satisfies OwnMerges);
  })
  .get("/ingredients/own/merges/preview", async (c) => {
    const actor = asOwner(c);
    const query = OwnMergePreviewQuery.safeParse(c.req.query());
    if (!query.success) throw notFound();
    const [sourceId, targetId] = [uuidOrMissing(query.data.sourceId), uuidOrMissing(query.data.targetId)];
    c.header("Cache-Control", "private, no-store");
    let out: OwnMergePreview;
    try {
      const { created, own } = await runMerge(c.get("deps").db, true, (tx) => mergeFoods(tx, actor, sourceId, targetId, null));
      if (!created) throw new AppError(409, "VERSION_CONFLICT", `«${own!.source.name}» è già unito a «${own!.target.name}». Ricarica la pagina.`, { retryable: true });
      out = { allowed: true, outcome: own!, fingerprint: fingerprintOf(own!) };
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== "MERGE_REFUSED") throw error;
      out = { allowed: false, reason: error.extra.details!.reason as MergeRefusal, message: error.message };
    }
    return c.json(out);
  })
  /** Only what the preview showed: 409 if by now it would do something else. Twice is one merge: 201, then 200 with the same answer. */
  .post("/ingredients/own/merges", async (c) => {
    const actor = asOwner(c);
    const body = await jsonBody(c, OwnMergeRequest);
    const [sourceId, targetId] = [uuidOrMissing(body.sourceId), uuidOrMissing(body.targetId)];
    const { mergeId, created, own } = await runMerge(c.get("deps").db, false, (tx) => mergeFoods(tx, actor, sourceId, targetId, body.fingerprint));
    return c.json({ mergeId, outcome: own! } satisfies OwnMergeResponse, created ? 201 : 200);
  })
  .get("/ingredients/own/merges/:id/undo", async (c) => {
    const actor = asOwner(c);
    const mergeId = uuidParam(c, "id");
    c.header("Cache-Control", "private, no-store");
    const { own } = await runMerge(c.get("deps").db, true, (tx) => undoMerge(tx, actor, mergeId, null));
    return c.json({ mergeId, outcome: own!, fingerprint: fingerprintOf(own!) } satisfies OwnUnmergePreview);
  })
  .post("/ingredients/own/merges/:id/undo", async (c) => {
    const actor = asOwner(c);
    const mergeId = uuidParam(c, "id");
    const { fingerprint } = await jsonBody(c, OwnUnmergeRequest);
    const { own } = await runMerge(c.get("deps").db, false, (tx) => undoMerge(tx, actor, mergeId, fingerprint));
    return c.json({ mergeId, outcome: own! } satisfies OwnUnmergeResponse);
  });
