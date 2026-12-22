import type { DuplicatePair, MergeItem, OperatorDuplicateDecisionResponse, OperatorDuplicates } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { findDuplicatePairs, findSimilarFoods, toldApart, type DuplicateFood, type DuplicatePairFound } from "@boh/domain";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { notFound } from "../http/errors.ts";
import { MERGE_ACTION, operatorSees, toMergeFood } from "./merge.ts";

/**
 * The suspicious pairs and the merges in force, for the operator (docs/algoritmi/alimenti.md §3.6).
 * Only names she may see: public foods with their public synonyms, and the proposals of her queue.
 */

type Food = typeof s.ingredients.$inferSelect;

/** «Non sono doppioni», in `ingredients.attributes`: beside what the seed keeps there. */
interface ToldApart {
  id: string;
  at: string;
}
function toldApartOf(food: Pick<Food, "attributes">): ToldApart[] {
  const list = (food.attributes as { distinctFrom?: unknown } | null)?.distinctFrom;
  return Array.isArray(list) ? list.filter((x): x is ToldApart => typeof x?.id === "string" && typeof x?.at === "string") : [];
}

/** Proposals get a key of their own, outside the seed's (step 9a): any other key is from the file. */
const fromSeed = (food: Pick<Food, "key">) => !food.key.startsWith("priv-");

/** Public and approved, or waiting in the queue: the foods that can be in a pair. */
const inCatalogue = or(and(isNull(s.ingredients.ownerPrincipalId), eq(s.ingredients.status, "approved")), eq(s.ingredients.status, "pending"));

const page = <T,>(items: T[], limit: number) => ({ total: items.length, items: items.slice(0, limit) });

/**
 * The similar foods of the last catalogue seen: comparing the names is the slow part, and the page asks
 * for it after every action. Compared again only when a name, a food or its kind changes.
 */
export class SimilarFoods {
  #of = "";
  #pairs: DuplicatePairFound[] = [];
  /** How many times they were compared: for the tests. */
  runs = 0;
  find(foods: readonly DuplicateFood[]): readonly DuplicatePairFound[] {
    const of = JSON.stringify(foods.map((f) => [f.id, f.name, f.plural, f.aliases, f.fromSeed, f.isPublic]));
    if (of !== this.#of) {
      this.#pairs = findSimilarFoods(foods);
      this.#of = of;
      this.runs++;
    }
    return this.#pairs;
  }
}
export const similarFoods = new SimilarFoods();

export async function loadDuplicates(db: Database, limits: { pairs: number; distinct: number }): Promise<OperatorDuplicates> {
  const foods = await db.select().from(s.ingredients).where(inCatalogue).orderBy(asc(s.ingredients.createdAt), asc(s.ingredients.id));
  const aliases = await db
    .select({ alias: s.ingredientAliases.aliasNormalized, ingredientId: s.ingredientAliases.ingredientId })
    .from(s.ingredientAliases)
    .where(and(isNull(s.ingredientAliases.ownerPrincipalId), eq(s.ingredientAliases.status, "approved")))
    .orderBy(asc(s.ingredientAliases.aliasNormalized), asc(s.ingredientAliases.id));
  const aliasesOf = new Map<string, string[]>();
  for (const a of aliases) aliasesOf.set(a.ingredientId, [...(aliasesOf.get(a.ingredientId) ?? []), a.alias]);
  const byId = new Map(foods.map((f) => [f.id, f]));
  const candidates = foods.map(
    (f): DuplicateFood => ({
      id: f.id,
      name: f.canonicalName,
      plural: f.pluralName,
      aliases: aliasesOf.get(f.id) ?? [],
      fromSeed: fromSeed(f),
      isPublic: f.status === "approved",
      parentId: f.parentId,
      distinctFrom: toldApartOf(f).map((d) => d.id),
    }),
  );
  const pairs = findDuplicatePairs(candidates, similarFoods.find(candidates)).map(
    (p): DuplicatePair => ({ source: toMergeFood(byId.get(p.sourceId)!), target: toMergeFood(byId.get(p.targetId)!), reason: p.reason, names: p.names }),
  );

  // A pair with a food merged, rejected or deleted since is no longer there to change.
  const distinct = foods
    .flatMap((f) => toldApartOf(f).flatMap((d) => (byId.has(d.id) ? [{ at: d.at, a: { id: f.id, name: f.canonicalName }, b: { id: d.id, name: byId.get(d.id)!.canonicalName } }] : [])))
    .sort((x, y) => y.at.localeCompare(x.at) || x.a.name.localeCompare(y.a.name, "it"))
    .map(({ a, b }) => ({ a, b }));
  return { pairs: page(pairs, limits.pairs), distinct: page(distinct, limits.distinct) };
}

/** «Non sono doppioni», or its undo. Kept on the food that is not the seed's, when only one is. */
export async function decideDuplicate(tx: Tx, operatorId: string, input: { aId: string; bId: string; decision: "distinct" | "restore" }, at: Date): Promise<OperatorDuplicateDecisionResponse> {
  const [aId, bId] = [input.aId.toLowerCase(), input.bId.toLowerCase()];
  const rows = await tx
    .select()
    .from(s.ingredients)
    .where(and(inArray(s.ingredients.id, [aId, bId]), inCatalogue))
    .orderBy(asc(s.ingredients.id))
    .for("no key update");
  const a = rows.find((r) => r.id === aId);
  const b = rows.find((r) => r.id === bId);
  if (!a || !b || a.id === b.id) throw notFound();
  const distinct = input.decision === "distinct";
  const asPair = (f: Food) => ({ id: f.id, distinctFrom: toldApartOf(f).map((d) => d.id) });
  const answer = { a: { id: a.id, name: a.canonicalName }, b: { id: b.id, name: b.canonicalName }, distinct };
  if (toldApart(asPair(a), asPair(b)) === distinct) return answer;

  const write = (food: Food, list: ToldApart[]) =>
    tx
      .update(s.ingredients)
      .set({ attributes: { ...(food.attributes as Record<string, unknown>), distinctFrom: list } })
      .where(eq(s.ingredients.id, food.id));
  if (distinct) {
    const [holder, other] = fromSeed(a) && !fromSeed(b) ? [b, a] : [a, b];
    await write(holder, [...toldApartOf(holder), { id: other.id, at: at.toISOString() }]);
  } else {
    for (const [food, other] of [[a, b], [b, a]] as const) {
      const list = toldApartOf(food);
      if (list.some((d) => d.id === other.id)) await write(food, list.filter((d) => d.id !== other.id));
    }
  }
  await tx.insert(s.auditEvents).values({
    actorPrincipalId: operatorId,
    action: distinct ? "catalog.duplicate.dismiss" : "catalog.duplicate.restore",
    resourceType: "ingredients",
    resourceId: a.id,
    diff: { before: { otherId: b.id, distinct: !distinct }, after: { otherId: b.id, distinct } },
  });
  return answer;
}

/** The merges in force, latest first: a merged food, and the audit row its undo starts from. */
export async function loadMerges(db: Database, operatorId: string, limit: number): Promise<{ total: number; items: MergeItem[] }> {
  const rows = await db.execute<{
    id: string;
    at: string;
    sourceId: string;
    sourceName: string;
    ownerId: string | null;
    before: Food["status"];
    intoId: string;
    intoName: string;
    nowId: string;
  }>(sql`
    select e.id, to_char(e.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at,
      i.id as "sourceId", i.canonical_name as "sourceName", i.owner_principal_id as "ownerId", e.before,
      coalesce(t.id::text, e.into) as "intoId", coalesce(t.canonical_name, e.into_name) as "intoName", i.merged_into_id as "nowId"
    from ingredients i
    join lateral (
      select a.id, a.created_at, a.diff->>'into' as into, a.diff->'before'->>'status' as before, a.diff->'after'->>'canonicalName' as into_name
      from audit_events a
      where a.resource_type = 'ingredients' and a.resource_id = i.id::text and a.action = ${MERGE_ACTION}
      order by a.created_at desc, a.id desc limit 1
    ) e on true
    left join ingredients t on t.id::text = e.into
    where i.status = 'merged'
    order by e.created_at desc, e.id desc`);
  // Someone else's private food was a proposal when it was merged: only those show here (§3.4).
  const items = [...rows]
    .filter((r) => operatorSees({ status: r.before, ownerPrincipalId: r.ownerId }, operatorId))
    .map((r): MergeItem => {
      const target = { id: r.intoId, name: r.intoName };
      return { id: r.id, source: { id: r.sourceId, name: r.sourceName }, target, mergedAt: r.at, blockedBy: r.nowId === r.intoId ? null : target };
    });
  return page(items, limit);
}
