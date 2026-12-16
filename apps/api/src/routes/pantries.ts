import { PantryCreate, PantryPatch, type PantrySummary } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { notFound, versionConflict } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { withIdempotency } from "../security/idempotency.ts";
import { requireSession } from "../security/session.ts";

type PantryRow = typeof s.pantries.$inferSelect;

const toSummary = (p: PantryRow): PantrySummary => ({
  id: p.id,
  name: p.name,
  version: p.version,
  createdAt: p.createdAt.toISOString(),
  updatedAt: p.updatedAt.toISOString(),
});

/** Every query filters by owner: knowing a UUID grants nothing (spec §23.2, AC-49). */
const owned = (principalId: string, id: string) => and(eq(s.pantries.id, id), eq(s.pantries.ownerPrincipalId, principalId));

export const pantryRoutes = new Hono<AppEnv>()
  .get("/pantries", async (c) => {
    const session = requireSession(c);
    const rows = await c
      .get("deps")
      .db.select()
      .from(s.pantries)
      .where(eq(s.pantries.ownerPrincipalId, session.principalId))
      .orderBy(asc(s.pantries.createdAt), asc(s.pantries.id));
    c.header("Cache-Control", "private, no-store");
    return c.json({ items: rows.map(toSummary) });
  })
  .post("/pantries", async (c) => {
    const session = requireSession(c);
    const body = await jsonBody(c, PantryCreate);
    const result = await withIdempotency(c, session.principalId, "pantries.create", body, async () => {
      const [row] = await c
        .get("deps")
        .db.insert(s.pantries)
        .values({ ownerPrincipalId: session.principalId, name: body.name })
        .returning();
      return { status: 201, body: toSummary(row!) };
    });
    return c.json(result.body, result.status);
  })
  .get("/pantries/:id", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const [row] = await c.get("deps").db.select().from(s.pantries).where(owned(session.principalId, id));
    if (!row) throw notFound();
    c.header("Cache-Control", "private, no-store");
    return c.json(toSummary(row));
  })
  .patch("/pantries/:id", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, PantryPatch);
    const { db } = c.get("deps");
    const [row] = await db
      .update(s.pantries)
      .set({ name: body.name, version: sql`${s.pantries.version} + 1`, updatedAt: sql`now()` })
      .where(and(owned(session.principalId, id), eq(s.pantries.version, body.expectedVersion)))
      .returning();
    if (row) return c.json(toSummary(row));
    const [current] = await db.select({ version: s.pantries.version }).from(s.pantries).where(owned(session.principalId, id));
    if (!current) throw notFound();
    throw versionConflict(current.version);
  })
  .delete("/pantries/:id", async (c) => {
    const session = requireSession(c);
    const id = uuidParam(c, "id");
    const deleted = await c.get("deps").db.delete(s.pantries).where(owned(session.principalId, id)).returning({ id: s.pantries.id });
    if (deleted.length === 0) throw notFound();
    return c.body(null, 204);
  });
