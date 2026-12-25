import type { DuplicatePair, MergeItem, OperatorDuplicateDecisionResponse, OperatorDuplicates, OwnFoods, OwnMergeItem } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { findDuplicatePairs, findSimilarFoods, toldApart, type DuplicateFood, type DuplicatePairFound } from "@boh/domain";
import { and, asc, eq, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { notFound } from "../http/errors.ts";
import { MERGE_ACTION, operatorSees, toMergeFood } from "./merge.ts";
import { foodUsage, noUsage } from "./own-usage.ts";

/**
 * The suspicious pairs and the merges in force, for the operator (docs/algoritmi/alimenti.md §3.6).
 * Only names she may see: public foods with their public synonyms, and the proposals of her queue.
 * Then the same for a person, among their own private foods alone.
 */

type Food = typeof s.ingredients.$inferSelect;

/** «Non sono doppioni», in `ingredients.attributes`: beside what the seed keeps there. */
interface ToldApart {
  id: string;
  at: string;
}
/** Who said it: for the owner of a proposal and for the operator they are two answers, each in its own page. */
type ToldBy = "distinctFrom" | "distinctForOwner";
function toldApartOf(food: Pick<Food, "attributes">, by: ToldBy = "distinctFrom"): ToldApart[] {
  const list = (food.attributes as Partial<Record<ToldBy, unknown>> | null)?.[by];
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
    const of = JSON.stringify(foods.map((f) => [f.id, f.name, f.plural, f.aliases, f.fromSeed, f.canStay]));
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
      canStay: f.status === "approved",
      parentId: f.parentId,
      distinctFrom: toldApartOf(f).map((d) => d.id),
    }),
  );
  const pairs = findDuplicatePairs(candidates, similarFoods.find(candidates)).map(
    (p): DuplicatePair => ({ source: toMergeFood(byId.get(p.sourceId)!), target: toMergeFood(byId.get(p.targetId)!), reason: p.reason, names: p.names }),
  );

  return { pairs: page(pairs, limits.pairs), distinct: page(pairsToldApart(foods, "distinctFrom"), limits.distinct) };
}

/** Latest first. A pair with a food merged, rejected or deleted since is no longer there to change. */
function pairsToldApart(foods: readonly Food[], by: ToldBy) {
  const byId = new Map(foods.map((f) => [f.id, f]));
  return foods
    .flatMap((f) => toldApartOf(f, by).flatMap((d) => (byId.has(d.id) ? [{ at: d.at, a: { id: f.id, name: f.canonicalName }, b: { id: d.id, name: byId.get(d.id)!.canonicalName } }] : [])))
    .sort((x, y) => y.at.localeCompare(x.at) || x.a.name.localeCompare(y.a.name, "it"))
    .map(({ a, b }) => ({ a, b }));
}

/** How many pairs a person gets: with the limit on private foods, more would be all alike. */
const OWN_PAIRS = 100;

const ownFoods = (principalId: string) => and(eq(s.ingredients.ownerPrincipalId, principalId), ne(s.ingredients.status, "merged"));

/**
 * One's own private foods, with where they are used, and the ones that look alike. Never compared with
 * the catalogue: a private food goes into a public one only through the operator (§3.6, §3.4).
 */
export async function loadOwnFoods(db: Database, principalId: string): Promise<OwnFoods> {
  const foods = await db.select().from(s.ingredients).where(ownFoods(principalId)).orderBy(asc(s.ingredients.createdAt), asc(s.ingredients.id));
  if (foods.length === 0) return { foods: [], pairs: { total: 0, items: [] }, distinct: [] };
  const ids = foods.map((f) => f.id);
  const [aliases, avoided, usage] = await Promise.all([
    db
      .select({ alias: s.ingredientAliases.aliasNormalized, ingredientId: s.ingredientAliases.ingredientId })
      .from(s.ingredientAliases)
      .where(and(eq(s.ingredientAliases.ownerPrincipalId, principalId), inArray(s.ingredientAliases.ingredientId, ids)))
      .orderBy(asc(s.ingredientAliases.aliasNormalized), asc(s.ingredientAliases.id)),
    db.select({ id: s.avoidedIngredients.ingredientId }).from(s.avoidedIngredients).where(and(eq(s.avoidedIngredients.principalId, principalId), inArray(s.avoidedIngredients.ingredientId, ids))),
    foodUsage(db, principalId),
  ]);
  const avoids = new Set(avoided.map((a) => a.id));
  const pairs = findDuplicatePairs(
    foods.map((f): DuplicateFood => ({
      id: f.id,
      name: f.canonicalName,
      plural: f.pluralName,
      aliases: aliases.filter((a) => a.ingredientId === f.id).map((a) => a.alias),
      fromSeed: false,
      canStay: true,
      parentId: f.parentId,
      distinctFrom: toldApartOf(f, "distinctForOwner").map((d) => d.id),
    })),
  );
  return {
    foods: foods
      .map((f) => ({ id: f.id, name: f.canonicalName, department: f.department, usage: usage.get(f.id) ?? noUsage(), avoided: avoids.has(f.id) }))
      .sort((a, b) => a.name.localeCompare(b.name, "it")),
    pairs: page(pairs.map(({ sourceId, targetId, reason }) => ({ sourceId, targetId, reason })), OWN_PAIRS),
    distinct: pairsToldApart(foods, "distinctForOwner"),
  };
}

type Decision = { aId: string; bId: string; decision: "distinct" | "restore" };

/** «Non sono doppioni», or its undo. Kept on the food that is not the seed's, when only one is. */
export const decideDuplicate = (tx: Tx, operatorId: string, input: Decision, at: Date) => decide(tx, operatorId, input, at, "distinctFrom", inCatalogue);

/** The same between two of one's own: the operator, who may have both in the queue, still sees the pair. */
export const decideOwnDuplicate = (tx: Tx, principalId: string, input: Decision, at: Date) => decide(tx, principalId, input, at, "distinctForOwner", ownFoods(principalId));

async function decide(tx: Tx, actorId: string, input: Decision, at: Date, by: ToldBy, among: SQL | undefined): Promise<OperatorDuplicateDecisionResponse> {
  const [aId, bId] = [input.aId.toLowerCase(), input.bId.toLowerCase()];
  const rows = await tx
    .select()
    .from(s.ingredients)
    .where(and(inArray(s.ingredients.id, [aId, bId]), among))
    .orderBy(asc(s.ingredients.id))
    .for("no key update");
  const a = rows.find((r) => r.id === aId);
  const b = rows.find((r) => r.id === bId);
  if (!a || !b || a.id === b.id) throw notFound();
  const distinct = input.decision === "distinct";
  const asPair = (f: Food) => ({ id: f.id, distinctFrom: toldApartOf(f, by).map((d) => d.id) });
  const answer = { a: { id: a.id, name: a.canonicalName }, b: { id: b.id, name: b.canonicalName }, distinct };
  if (toldApart(asPair(a), asPair(b)) === distinct) return answer;

  const write = (food: Food, list: ToldApart[]) =>
    tx
      .update(s.ingredients)
      .set({ attributes: { ...(food.attributes as Record<string, unknown>), [by]: list } })
      .where(eq(s.ingredients.id, food.id));
  if (distinct) {
    const [holder, other] = fromSeed(a) && !fromSeed(b) ? [b, a] : [a, b];
    await write(holder, [...toldApartOf(holder, by), { id: other.id, at: at.toISOString() }]);
  } else {
    for (const [food, other] of [[a, b], [b, a]] as const) {
      const list = toldApartOf(food, by);
      if (list.some((d) => d.id === other.id)) await write(food, list.filter((d) => d.id !== other.id));
    }
  }
  await tx.insert(s.auditEvents).values({
    actorPrincipalId: actorId,
    action: distinct ? "catalog.duplicate.dismiss" : "catalog.duplicate.restore",
    resourceType: "ingredients",
    resourceId: a.id,
    diff: { before: { otherId: b.id, distinct: !distinct }, after: { otherId: b.id, distinct } },
  });
  return answer;
}

/**
 * The merges in force, latest first: a merged food, and the audit row its undo starts from. Not the ones
 * a person made of their own foods, which are nobody else's business.
 */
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
      select a.id, a.created_at, a.diff->>'into' as into, a.diff->'before'->>'status' as before, a.diff->'after'->>'canonicalName' as into_name, a.diff->>'scope' as scope
      from audit_events a
      where a.resource_type = 'ingredients' and a.resource_id = i.id::text and a.action = ${MERGE_ACTION}
      order by a.created_at desc, a.id desc limit 1
    ) e on true
    left join ingredients t on t.id::text = e.into
    where i.status = 'merged' and e.scope is null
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

/** The merges a person made of their own foods and in force, latest first. */
export async function loadOwnMerges(db: Database, principalId: string): Promise<OwnMergeItem[]> {
  const rows = await db.execute<{ id: string; at: string; sourceId: string; sourceName: string; intoId: string; intoName: string; nowId: string; nowMine: boolean }>(sql`
    select e.id, to_char(e.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at,
      i.id as "sourceId", i.canonical_name as "sourceName", e.diff->>'into' as "intoId",
      coalesce(t.canonical_name, e.diff->'after'->>'canonicalName') as "intoName",
      i.merged_into_id as "nowId", coalesce(n.owner_principal_id = ${principalId}::uuid, false) as "nowMine"
    from ingredients i
    join lateral (
      select a.id, a.created_at, a.diff, a.actor_principal_id from audit_events a
      where a.resource_type = 'ingredients' and a.resource_id = i.id::text and a.action = ${MERGE_ACTION}
      order by a.created_at desc, a.id desc limit 1
    ) e on e.diff->>'scope' = 'own' and e.actor_principal_id = ${principalId}::uuid
    left join ingredients t on t.id::text = e.diff->>'into' and t.owner_principal_id = ${principalId}::uuid
    left join ingredients n on n.id = i.merged_into_id
    where i.status = 'merged' and i.owner_principal_id = ${principalId}::uuid
    order by e.created_at desc, e.id desc`);
  return [...rows].map((r) => ({
    id: r.id,
    source: { id: r.sourceId, name: r.sourceName },
    target: { id: r.intoId, name: r.intoName },
    mergedAt: r.at,
    blocked: !r.nowMine ? "now_public" : r.nowId === r.intoId ? null : "merged_again",
  }));
}
