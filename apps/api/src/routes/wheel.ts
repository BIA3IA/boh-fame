import { WheelFillRequest, type Category, type WheelFillResponse } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { nextMainMeal, planWheelFill, tasteProfile } from "@boh/domain";
import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { AppEnv } from "../http/env.ts";
import { jsonBody } from "../http/validate.ts";
import { accountIdOf } from "../security/session.ts";
import { baseColumns, catalogConditions, loadExtras, type BaseRow } from "./recipes.ts";
import { loadCooked } from "../recommend/load.ts";

/** The personal wheel («Boh, sceglie la ruota»): its entries stay in the browser. */
export const wheelRoutes = new Hono<AppEnv>()
  /**
   * «Riempila con qualcosa che potrebbe piacermi»: Sorprendimi's recommender on the visible
   * catalogue (`planWheelFill`), which keeps only the ready recipes (filter 2). Open to guests;
   * for everybody the draw follows the next main meal from the clock (lunch until 15:00, then
   * dinner: docs/algoritmi/consigli.md §5.4, decision 5); a signed-in person's taste profile and
   * allergies are applied as in «Boh, scegli tu».
   */
  .post("/wheel-fill", async (c) => {
    const body = await jsonBody(c, WheelFillRequest);
    const accountId = accountIdOf(c);
    const { db } = c.get("deps");
    const now = c.get("deps").now?.() ?? new Date();
    const rows = (await db
      .select(baseColumns)
      .from(s.recipes)
      .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
      .innerJoin(s.recipeSources, eq(s.recipeSources.id, s.recipes.sourceId))
      .where(and(...catalogConditions(accountId, { q: "", categories: [], occasions: [], attributes: [], difficulty: [], maxTotalMinutes: null, mine: false })))) as BaseRow[];
    const extras = await loadExtras(db, rows, accountId);
    const taste = accountId && rows.length ? tasteProfile(await loadCooked(db, accountId, now), extras.favorites, now) : null;

    const candidates = rows.map((row) => {
      const categories = (extras.tags.get(row.versionId) ?? []).filter((t) => t.type === "category").map((t) => t.slug);
      return {
        id: row.id,
        category: (categories[0] ?? null) as Category | null,
        categories,
        totalMinutes: row.totalMinutes,
        dietary: extras.dietary.get(row.versionId)?.status ?? null,
        status: row.status,
        row,
      };
    });
    const picks = planWheelFill(candidates, body.count, body.seed ?? randomBytes(8).toString("hex"), { onWheel: body.exclude, taste, meal: nextMainMeal(now) });
    const response: WheelFillResponse = {
      personal: accountId !== null,
      items: picks.map(({ candidate, reason }) => ({
        recipeId: candidate.id,
        slug: candidate.row.slug,
        title: candidate.row.title,
        category: candidate.category,
        reason,
        dietary: extras.dietary.get(candidate.row.versionId) ?? null,
      })),
    };
    c.header("Cache-Control", "private, no-store");
    return c.json(response);
  });
