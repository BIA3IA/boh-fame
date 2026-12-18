import { WheelFillRequest, type Category, type WheelFillResponse } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { planWheelFill, seededRandom, type WheelFillCandidate } from "@boh/domain";
import { randomBytes } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { AppEnv } from "../http/env.ts";
import { jsonBody } from "../http/validate.ts";
import { accountIdOf } from "../security/session.ts";
import { baseColumns, catalogConditions, loadExtras, type BaseRow } from "./recipes.ts";

const DAY_MS = 86_400_000;

/** The personal wheel («Boh, sceglie la ruota»): its entries stay in the browser. */
export const wheelRoutes = new Hono<AppEnv>()
  /**
   * «Riempila con qualcosa che potrebbe piacermi» for the personal wheel. Open to
   * guests (the visible catalogue, varied); a signed-in person also gets their
   * ratings, favourites, recent history and allergies applied.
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

    // The latest verdict and the latest time cooked, per recipe (own records only).
    const feedback = new Map<string, "again" | "meh" | "never">();
    const lastCooked = new Map<string, Date>();
    if (accountId && rows.length) {
      const records = await db
        .select({ recipeId: s.cookingRecords.recipeId, feedback: s.cookingRecords.feedback, cookedAt: s.cookingRecords.cookedAt })
        .from(s.cookingRecords)
        .where(and(eq(s.cookingRecords.ownerPrincipalId, accountId), inArray(s.cookingRecords.recipeId, rows.map((r) => r.id))))
        .orderBy(desc(s.cookingRecords.cookedAt));
      for (const r of records) {
        if (!r.recipeId) continue;
        if (!lastCooked.has(r.recipeId)) lastCooked.set(r.recipeId, r.cookedAt);
        if (r.feedback && !feedback.has(r.recipeId)) feedback.set(r.recipeId, r.feedback);
      }
    }

    const candidates = rows.map((r) => {
      const cooked = lastCooked.get(r.id);
      const category = (extras.tags.get(r.versionId)?.find((t) => t.type === "category")?.slug ?? null) as Category | null;
      const dietary = extras.dietary.get(r.versionId) ?? null;
      const candidate: WheelFillCandidate & { row: BaseRow; categorySlug: Category | null } = {
        id: r.id,
        category,
        favorite: extras.favorites.has(r.id),
        feedback: feedback.get(r.id) ?? null,
        cookedDaysAgo: cooked ? Math.floor((now.getTime() - cooked.getTime()) / DAY_MS) : null,
        dietary: dietary?.status ?? null,
        row: r,
        categorySlug: category,
      };
      return candidate;
    });
    const random = seededRandom(body.seed ?? randomBytes(8).toString("hex"));
    const picks = planWheelFill(candidates, body.count, random, { exclude: body.exclude });
    const response: WheelFillResponse = {
      personal: accountId !== null,
      items: picks.map(({ candidate, reason }) => ({
        recipeId: candidate.id,
        slug: candidate.row.slug,
        title: candidate.row.title,
        category: candidate.categorySlug,
        reason,
        dietary: extras.dietary.get(candidate.row.versionId) ?? null,
      })),
    };
    c.header("Cache-Control", "private, no-store");
    return c.json(response);
  });
