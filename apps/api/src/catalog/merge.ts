import { createHash } from "node:crypto";
import type { Allergen, ConversionConflict, MergeCounts, MergeFood, MergeOutcome, MergeRefusal, MergeWarning, OwnMergeOutcome, OwnUnmergeOutcome, UnmergeOutcome } from "@boh/contracts";
import { acceptedByParent, fileAllergensOf, lockVocabulary, schema as s, UNMERGE_ACTION, type Database, type Tx } from "@boh/db";
import { canLearnPrivateAlias, isAncestor, mergeRefusal, normalizeIngredientName, uniteAllergens, type EngineConversion } from "@boh/domain";
import { and, asc, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { AppError, notFound } from "../http/errors.ts";
import { pantryVisible } from "../houses/access.ts";
import { dec } from "../pricing/visibility.ts";
import { foodUsage, noUsage } from "./own-usage.ts";
import { linesBeforeMerge, takeLinesApart, type LinesApart, type LinesBefore } from "./unmerge-lines.ts";

/**
 * Merging two foods and undoing it (docs/algoritmi/alimenti.md §3.6; docs/decisions.md, «Catalogo,
 * passo 9b»).
 *
 * The food that goes stays in the table with `merged_into_id`, and every reader follows it. Recipe
 * lines, revisions and quotes are never rewritten. The rows that are not history move to the food
 * that stays: only their ingredient changes, so whatever else they hold is never touched, here or
 * in the undo. The audit row of the merge has the id of each one, which is all the undo needs. The
 * recipe lines written meanwhile are the only ones the undo has to tell apart (`unmerge-lines.ts`).
 *
 * Locks, always in this order: the vocabulary; the pantries of the rows to move, by id; the foods
 * (the one that goes FOR UPDATE, so nobody can write a new row on it); then the rows. Pantry writes
 * take the pantry, then the food (`holdEffectiveIngredients`), then the rows; whoever links a recipe
 * line shares the vocabulary (`holdVocabulary`), then takes the line.
 *
 * Two people use it (`MergeActor`): the operator on the catalogue, and anyone on their own private
 * foods. The work is the same; what changes is which foods and merges exist for them, which food can
 * stay, and what they are told.
 */

type Food = typeof s.ingredients.$inferSelect;

/**
 * Who merges, and as what. `own`: only their private foods, both of them, and only the merges they made
 * that way: neither the operator's of the same foods, nor theirs for the operator.
 */
export interface MergeActor {
  id: string;
  scope: "catalogue" | "own";
}

export const MERGE_ACTION = "catalog.ingredient.merge";
/** A package opened out of a lot while its food has others merged into it: `diff.from` is that lot. */
export const LOT_SPLIT_ACTION = "pantry.lot.split";

/**
 * The tables whose rows move. `same`: the rest of the unique key, so a row the target already has
 * stays where it is (§3.6 point 4). `versioned`: the row counts its edits.
 */
const MOVES = {
  aliases: { table: "ingredient_aliases", same: ["alias_normalized", "owner_principal_id"], versioned: false },
  conversions: { table: "unit_conversions", same: ["from_unit", "from_unit_text", "to_unit", "size"], versioned: false },
  matches: { table: "product_matches", same: ["product_id", "owner_principal_id"], versioned: false },
  mappings: { table: "provider_product_mappings", same: null, versioned: false },
  lots: { table: "pantry_lots", same: null, versioned: true },
  staples: { table: "pantry_staples", same: ["pantry_id"], versioned: true },
  roomItems: { table: "room_shared_items", same: null, versioned: false },
} as const satisfies Record<string, { table: string; same: readonly string[] | null; versioned: boolean }>;
type MoveKind = keyof typeof MOVES;
const KINDS = Object.keys(MOVES) as MoveKind[];

interface MovedRow {
  id: string;
  /** Only where the row counts its edits: to say, in the undo, that it was edited. */
  version?: number;
}

/** What the audit row of a merge keeps in `diff`. Every moved row was on the food that went (`resource_id`). */
interface MergeRecord {
  /** Made by a person among their own private foods. Without it, by the operator. */
  scope?: "own";
  before: { status: Food["status"]; ownerPrincipalId: string | null; canonicalName: string };
  after: { status: "merged"; mergedIntoId: string; canonicalName: string };
  into: string;
  moved: Record<MoveKind, MovedRow[]>;
  avoided: Array<{ principalId: string; createdAt: string }>;
  /** Who avoided both: their row stayed on the food that went, and goes if they save their list again. */
  avoidedBoth: string[];
  /** The staples of who had both, likewise. */
  leftStaples: Array<{ id: string; pantryId: string; thresholdQuantity: string | null; thresholdUnit: string | null }>;
  children: Array<{ id: string; acceptedByParent: boolean }>;
  redirects: string[];
  createdAliases: string[];
  target: { addedAllergens: Allergen[]; addedMayContain: Allergen[]; stoppedAccepted: boolean };
  /** The recipe lines there were: any other on the food that stayed is from during the merge. */
  lines: LinesBefore;
  outcome: MergeOutcome;
  /** With `scope`: what the person was told. */
  own?: OwnMergeOutcome;
}

interface UnmergeRecord {
  scope?: "own";
  mergeId: string;
  into: string;
  before: { status: "merged"; mergedIntoId: string };
  after: { status: Food["status"] };
  /** Not brought back, by table: they stay on the food they had been moved to. */
  left: Record<MoveKind | "avoided" | "children" | "redirects", string[]>;
  /** Added by this merge, but another food merged there has them too: that one's undo takes them away. */
  pending: MergeRecord["target"];
  /** Taken again from what is merged into the food that comes back: a seed may have reset it meanwhile. */
  regained: { allergens: Allergen[]; mayContain: Allergen[] };
  /** Foods of the two families no longer accepted by their parent. */
  unaccepted: string[];
  lines: LinesApart;
  outcome: UnmergeOutcome;
  own?: OwnUnmergeOutcome;
}

const noCounts = (): MergeCounts => ({ aliases: 0, conversions: 0, products: 0, lots: 0, staples: 0, roomItems: 0, children: 0, redirects: 0 });
const countOf = (kind: MoveKind): keyof MergeCounts => (kind === "matches" || kind === "mappings" ? "products" : kind);
const uuids = (ids: readonly string[]): SQL => sql`array[${ids.length ? sql.join(ids.map((id) => sql`${id}`), sql`, `) : sql``}]::uuid[]`;
const textArray = (ids: readonly string[]): SQL => sql`array[${ids.length ? sql.join(ids.map((id) => sql`${id}`), sql`, `) : sql``}]::text[]`;
const minus = (a: readonly Allergen[], b: readonly Allergen[]) => a.filter((x) => !b.includes(x));
const union = (...lists: Array<readonly Allergen[]>) => [...new Set(lists.flat())].sort();
/** The rule of the seed (§3.2) on rows of the table: unreviewed allergens are never accepted. */
const accepts = (parent: Pick<Food, "allergens" | "mayContain">, child: Pick<Food, "allergens" | "mayContain">) => {
  const known = (f: Pick<Food, "allergens" | "mayContain">) => ({ ...(f.allergens ? { allergens: f.allergens } : {}), mayContain: f.mayContain });
  return acceptedByParent(known(child), known(parent));
};

/**
 * Never accept a child its parent no longer covers: after an undo the parent may have fewer
 * allergens than when the child was accepted (§3.2). It only takes away, never accepts.
 */
async function dropUncovered(tx: Tx, which: SQL): Promise<string[]> {
  const children = await tx
    .select()
    .from(s.ingredients)
    .where(and(eq(s.ingredients.acceptedByParent, true), which))
    .orderBy(asc(s.ingredients.id))
    .for("no key update");
  const parentIds = [...new Set(children.flatMap((c) => (c.parentId ? [c.parentId] : [])))];
  const parents = new Map(parentIds.length ? (await tx.select().from(s.ingredients).where(inArray(s.ingredients.id, parentIds))).map((p) => [p.id, p]) : []);
  const out = children.filter((c) => !c.parentId || !accepts(parents.get(c.parentId)!, c)).map((c) => c.id);
  if (out.length) await tx.update(s.ingredients).set({ acceptedByParent: false, updatedAt: sql`now()` }).where(inArray(s.ingredients.id, out));
  return out;
}

/** The digest of an outcome: a confirmation is good only for what its preview showed. */
type AnyOutcome = MergeOutcome | UnmergeOutcome | OwnMergeOutcome | OwnUnmergeOutcome;
export const fingerprintOf = (outcome: AnyOutcome) => createHash("sha256").update(JSON.stringify(outcome)).digest("hex");

/** Throwing rolls the whole operation back. A preview expects nothing. */
function checkSeen(outcome: AnyOutcome, seen: string | null) {
  if (seen !== null && seen !== fingerprintOf(outcome)) {
    throw new AppError(409, "VERSION_CONFLICT", "Nel frattempo è cambiato che cosa si sposta. Ricarica e controlla di nuovo prima di confermare.", { retryable: true });
  }
}

/** What the operator may see of a food: someone else's private one, outside the queue, does not exist (§3.4). */
export function operatorSees(food: Pick<Food, "status" | "ownerPrincipalId">, operatorId: string): boolean {
  return food.ownerPrincipalId === null || food.status === "pending" || food.ownerPrincipalId === operatorId;
}

/** Made as the one who asks now: the merges of a person don't exist for the operator, and the other way round. */
const madeAs = (record: Pick<MergeRecord, "scope">, actor: MergeActor) => (record.scope === "own") === (actor.scope === "own");

export const toMergeFood = (f: Pick<Food, "id" | "canonicalName" | "status" | "ownerPrincipalId" | "baseDimension">): MergeFood => ({
  id: f.id,
  name: f.canonicalName,
  kind: f.status === "pending" ? "proposal" : f.ownerPrincipalId ? "own" : "public",
  baseDimension: f.baseDimension,
});

const REFUSED: Record<MergeRefusal, (source: string, target: string) => string> = {
  same_food: () => "Scegli due alimenti diversi.",
  target_not_public: (_s, t) => `«${t}» non è nel catalogo pubblico: approvalo prima, oppure uniscilo tu a un alimento pubblico.`,
  family: (src, t) => `«${t}» fa parte della famiglia di «${src}»: si può unire solo «${t}» a «${src}», non il contrario.`,
  dimensions: (src, t) => `«${src}» e «${t}» si misurano in modo diverso e nessuna conversione collega le due misure.`,
};

/** For who has never seen a conversion. */
const measuredApart = (source: string, target: string) => `«${source}» e «${target}» si misurano in modo diverso, uno per esempio a peso e l'altro a pezzi: non si possono unire.`;

/** The set of pantries changed while we were taking the locks: start again. */
class Again extends Error {}
/** Carries the result of a dry run out of the transaction it rolls back. */
class DryRun<T> extends Error {
  readonly result: T;
  constructor(result: T) {
    super("dry run");
    this.result = result;
  }
}

const RETRY_CODES = new Set(["40P01", "40001", "23505"]);
const ATTEMPTS = 3;

/**
 * Run in a transaction; again when Postgres broke a deadlock, or someone wrote the same row on the
 * other food meanwhile. A dry run does the same work and rolls it back: the preview can't disagree
 * with what the button does.
 */
export async function runMerge<T>(db: Database, dryRun: boolean, work: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        const result = await work(tx);
        if (dryRun) throw new DryRun(result);
        return result;
      });
    } catch (error) {
      if (error instanceof DryRun) return error.result as T;
      const e = error as { code?: unknown; cause?: { code?: unknown } };
      if (!(error instanceof Again) && !RETRY_CODES.has(String(e.code ?? e.cause?.code))) throw error;
      if (attempt >= ATTEMPTS) throw new AppError(409, "VERSION_CONFLICT", "Qualcuno sta usando questi alimenti proprio ora. Riprova.", { retryable: true });
    }
  }
}

/** Lock the pantries `find` gives, then the two foods; `find` must still give the same once nobody can add rows. */
async function lockFoods(tx: Tx, goingId: string, stayingId: string, find: () => Promise<string[]>): Promise<{ going: Food | undefined; staying: Food | undefined }> {
  const locked = await find();
  if (locked.length) await tx.select({ id: s.pantries.id }).from(s.pantries).where(inArray(s.pantries.id, locked)).orderBy(asc(s.pantries.id)).for("update");
  const read = async (id: string) => {
    const q = tx.select().from(s.ingredients).where(eq(s.ingredients.id, id));
    return (await (id === goingId ? q.for("update") : q.for("no key update")))[0];
  };
  const rows = new Map<string, Food | undefined>();
  for (const id of [...new Set([goingId, stayingId])].sort()) rows.set(id, await read(id));
  if ((await find()).some((id) => !locked.includes(id))) throw new Again();
  return { going: rows.get(goingId), staying: rows.get(stayingId) };
}

const idsOf = (rows: Iterable<Record<string, unknown>>) => [...rows].map((r) => String(r.id));

/**
 * Point the rows of one table from a food to another, except those the other already has. `only`:
 * just these rows (the undo).
 */
async function moveRows(tx: Tx, kind: MoveKind, from: string, to: string, only?: readonly string[]): Promise<MovedRow[]> {
  if (only && only.length === 0) return [];
  const { table, same, versioned } = MOVES[kind];
  const t = sql.identifier(table);
  const twin = same
    ? sql` and not exists (select 1 from ${t} o where o.ingredient_id = ${to}::uuid and ${sql.join(
        same.map((c) => sql`o.${sql.identifier(c)} is not distinct from m.${sql.identifier(c)}`),
        sql` and `,
      )})`
    : sql``;
  const rows = await tx.execute<{ id: string; version?: number }>(sql`
    update ${t} m set ingredient_id = ${to}::uuid
    where m.ingredient_id = ${from}::uuid${only ? sql` and m.id = any(${uuids(only)})` : sql``}${twin}
    returning m.id${versioned ? sql`, m.version` : sql``}`);
  return [...rows].map((r) => (versioned ? { id: r.id, version: Number(r.version) } : { id: r.id }));
}

const loadParents = async (tx: Tx) =>
  new Map((await tx.select({ id: s.ingredients.id, parentId: s.ingredients.parentId }).from(s.ingredients)).map((r) => [r.id, r.parentId]));

async function conversionsOf(tx: Tx, ids: string[]): Promise<EngineConversion[]> {
  // The ones the cost engine uses: approved, for any size.
  const rows = await tx
    .select()
    .from(s.unitConversions)
    .where(and(eq(s.unitConversions.status, "approved"), isNull(s.unitConversions.size), or(isNull(s.unitConversions.ingredientId), inArray(s.unitConversions.ingredientId, ids))));
  return rows.map((c) => ({ ingredientId: c.ingredientId, fromUnit: c.fromUnit, fromUnitText: c.fromUnitText, toUnit: c.toUnit, factor: dec(c.factor), provenance: c.provenance }));
}

/** The conversions still on `from` because `to` has its own for the same unit. */
async function conversionConflicts(tx: Tx, from: string, to: string): Promise<ConversionConflict[]> {
  const rows = await tx.execute<{ from: string; to: ConversionConflict["to"]; size: string | null; kept: string; left: string }>(sql`
    select coalesce(a.from_unit::text, a.from_unit_text) as "from", a.to_unit as "to", a.size, b.factor::text as kept, a.factor::text as "left"
    from unit_conversions a join unit_conversions b on b.ingredient_id = ${to}::uuid
      and b.from_unit is not distinct from a.from_unit and b.from_unit_text is not distinct from a.from_unit_text
      and b.to_unit = a.to_unit and b.size is not distinct from a.size
    where a.ingredient_id = ${from}::uuid order by 1, 2, 3`);
  return [...rows].map((r) => ({ ...r, kept: dec(r.kept), left: dec(r.left) }));
}

/**
 * The name and plural of the food that goes, as synonyms of the one that stays, when nothing says
 * them yet: a proposal never had a synonym of its own. They belong to whom the name belonged: a
 * proposal's only to who wrote it (§3.4), and never where the words name an allergen the food
 * doesn't have (§6.5).
 */
async function keepNames(tx: Tx, source: Food, target: Food, allergens: Pick<Food, "allergens" | "mayContain">): Promise<string[]> {
  const isPublic = source.status === "approved" && source.ownerPrincipalId === null;
  // Nobody's proposal: nobody's name to keep.
  if (!isPublic && source.ownerPrincipalId === null) return [];
  const own = new Set([target.canonicalName, target.pluralName].map((n) => n && normalizeIngredientName(n)));
  const names = [
    { text: source.canonicalName, kind: "sinonimo" as const },
    ...(source.pluralName ? [{ text: source.pluralName, kind: "plurale" as const }] : []),
  ].map((n) => ({ ...n, alias: normalizeIngredientName(n.text) }));
  const created: string[] = [];
  for (const n of names) {
    if (n.alias.length < 2 || own.has(n.alias) || (!isPublic && !canLearnPrivateAlias(n.text, allergens))) continue;
    own.add(n.alias);
    const [known] = await tx
      .select({ id: s.ingredientAliases.id })
      .from(s.ingredientAliases)
      .where(and(eq(s.ingredientAliases.ingredientId, target.id), eq(s.ingredientAliases.aliasNormalized, n.alias), isNull(s.ingredientAliases.ownerPrincipalId), eq(s.ingredientAliases.status, "approved")));
    if (known) continue;
    const rows = await tx
      .insert(s.ingredientAliases)
      .values({
        aliasNormalized: n.alias,
        ingredientId: target.id,
        scope: isPublic ? "public" : "private",
        ownerPrincipalId: source.ownerPrincipalId,
        kind: n.kind,
        source: isPublic ? "operatore" : "utente",
      })
      .onConflictDoNothing()
      .returning({ id: s.ingredientAliases.id });
    created.push(...idsOf(rows));
  }
  return created;
}

async function latestMerge(tx: Database | Tx, sourceId: string) {
  const [event] = await tx
    .select()
    .from(s.auditEvents)
    .where(and(eq(s.auditEvents.resourceType, "ingredients"), eq(s.auditEvents.resourceId, sourceId), eq(s.auditEvents.action, MERGE_ACTION)))
    .orderBy(desc(s.auditEvents.createdAt), desc(s.auditEvents.id))
    .limit(1);
  return event ? { id: event.id, record: event.diff as MergeRecord } : null;
}

export interface MergeResult {
  mergeId: string;
  /** False when the two were already merged this way: nothing was written. */
  created: boolean;
  outcome: MergeOutcome;
  /** Only for the `own` scope: what the person sees, and what the fingerprint is of. */
  own?: OwnMergeOutcome;
}

/** Before any lock: whoever asks about foods that are not theirs makes nobody wait. */
async function assertOwn(tx: Tx, principalId: string, ids: readonly string[]) {
  const rows = await tx.select({ id: s.ingredients.id }).from(s.ingredients).where(and(inArray(s.ingredients.id, [...ids]), eq(s.ingredients.ownerPrincipalId, principalId)));
  if (rows.length < new Set(ids).size) throw notFound();
}

/** Merge `sourceId` into `targetId` (§3.6). Call it inside `runMerge`. `seen`: the preview's fingerprint. */
export async function mergeFoods(tx: Tx, actor: MergeActor, goingId: string, stayingId: string, seen: string | null): Promise<MergeResult> {
  // As Postgres writes them, to compare them with the ones of the rows.
  const sourceId = goingId.toLowerCase();
  const targetId = stayingId.toLowerCase();
  const asOwner = actor.scope === "own";
  if (asOwner) await assertOwn(tx, actor.id, [sourceId, targetId]);
  await lockVocabulary(tx);
  const { going: source, staying: target } = await lockFoods(tx, sourceId, targetId, async () =>
    idsOf(
      await tx.execute(sql`
        select pantry_id as id from pantry_lots where ingredient_id = ${sourceId}::uuid
        union select pantry_id from pantry_staples where ingredient_id = ${sourceId}::uuid`),
    ),
  );
  if (!source || !target) throw notFound();
  // Approved while we waited: it is everyone's now.
  if (asOwner && (source.ownerPrincipalId !== actor.id || target.ownerPrincipalId !== actor.id)) throw notFound();
  if (source.status === "merged") {
    const last = await latestMerge(tx, sourceId);
    if (!last || !madeAs(last.record, actor) || (!asOwner && !operatorSees(last.record.before, actor.id))) throw notFound();
    if (source.mergedIntoId === targetId && last.record.into === targetId) return { mergeId: last.id, created: false, outcome: last.record.outcome, ...(last.record.own ? { own: last.record.own } : {}) };
    throw new AppError(409, "VERSION_CONFLICT", `«${source.canonicalName}» è già unito a un altro alimento. Ricarica la pagina.`, { retryable: true });
  }
  if (asOwner) {
    if (target.status === "merged") {
      const last = await latestMerge(tx, targetId);
      if (!last || !madeAs(last.record, actor)) throw notFound();
    }
  } else {
    if (!operatorSees(source, actor.id)) throw notFound();
    if (target.status === "merged" ? target.ownerPrincipalId !== null : !operatorSees(target, actor.id)) throw notFound();
  }
  if (target.status === "merged") {
    throw new AppError(409, "VERSION_CONFLICT", `«${target.canonicalName}» è già unito a un altro alimento: scegli quello. Ricarica la pagina.`, { retryable: true });
  }

  const parentOf = await loadParents(tx);
  const canStay = (f: Food) => asOwner || (f.status === "approved" && f.ownerPrincipalId === null);
  const reason = mergeRefusal({
    source: { id: source.id, baseDimension: source.baseDimension, canStay: canStay(source) },
    target: { id: target.id, baseDimension: target.baseDimension, canStay: canStay(target) },
    parentOf,
    conversions: await conversionsOf(tx, [source.id, target.id]),
  });
  if (reason) throw new AppError(422, "MERGE_REFUSED", (asOwner && reason === "dimensions" ? measuredApart : REFUSED[reason])(source.canonicalName, target.canonicalName), { details: { reason } });

  // As it is before anything moves.
  const usage = asOwner ? ((await foodUsage(tx, actor.id)).get(source.id) ?? noUsage()) : null;
  const lines = await linesBeforeMerge(tx, source.id, target.id);
  const moved = {} as Record<MoveKind, MovedRow[]>;
  const movedCounts = noCounts();
  const leftCounts = noCounts();
  for (const kind of KINDS) {
    moved[kind] = await moveRows(tx, kind, source.id, target.id);
    movedCounts[countOf(kind)] += moved[kind].length;
    const [{ n } = { n: 0 }] = await tx.execute<{ n: number }>(sql`select count(*)::int as n from ${sql.identifier(MOVES[kind].table)} where ingredient_id = ${source.id}::uuid`);
    leftCounts[countOf(kind)] += n;
  }

  // `created_at` as text: the undo tells by it whether the person wrote their list again.
  const avoided = [
    ...(await tx.execute<{ principalId: string; createdAt: string }>(sql`
      update avoided_ingredients m set ingredient_id = ${target.id}::uuid
      where m.ingredient_id = ${source.id}::uuid
        and not exists (select 1 from avoided_ingredients o where o.ingredient_id = ${target.id}::uuid and o.principal_id = m.principal_id)
      returning m.principal_id as "principalId", m.created_at::text as "createdAt"`)),
  ];
  const avoidedBoth = (await tx.select({ id: s.avoidedIngredients.principalId }).from(s.avoidedIngredients).where(eq(s.avoidedIngredients.ingredientId, source.id))).map((r) => r.id);
  const leftStaples = await tx
    .select({ id: s.pantryStaples.id, pantryId: s.pantryStaples.pantryId, thresholdQuantity: s.pantryStaples.thresholdQuantity, thresholdUnit: s.pantryStaples.thresholdUnit })
    .from(s.pantryStaples)
    .where(eq(s.pantryStaples.ingredientId, source.id));

  // The union of the allergens, before the family: what a parent accepts depends on them (§3.2).
  const joined = uniteAllergens(target, [source]);
  const added: MergeRecord["target"] = {
    addedAllergens: minus(joined.allergens ?? [], target.allergens ?? []),
    addedMayContain: minus(joined.mayContain, target.mayContain),
    stoppedAccepted: false,
  };
  if (target.acceptedByParent && target.parentId) {
    const [parent] = await tx.select().from(s.ingredients).where(eq(s.ingredients.id, target.parentId));
    added.stoppedAccepted = !parent || !accepts(parent, joined);
  }
  if (added.addedAllergens.length || added.addedMayContain.length || added.stoppedAccepted) {
    await tx
      .update(s.ingredients)
      .set({ ...joined, ...(added.stoppedAccepted ? { acceptedByParent: false } : {}), updatedAt: sql`now()` })
      .where(eq(s.ingredients.id, target.id));
  }

  const children = await tx.select().from(s.ingredients).where(eq(s.ingredients.parentId, source.id)).orderBy(asc(s.ingredients.id)).for("no key update");
  for (const child of children) {
    // Never accepted where it was not: the file can leave a child out for reasons of its own.
    await tx
      .update(s.ingredients)
      .set({ parentId: target.id, acceptedByParent: child.acceptedByParent && accepts(joined, child), updatedAt: sql`now()` })
      .where(eq(s.ingredients.id, child.id));
  }
  movedCounts.children = children.length;

  // No chains (§3.6 point 6): what had been merged into the source reads the target directly.
  const redirects = idsOf(
    await tx.update(s.ingredients).set({ mergedIntoId: target.id, updatedAt: sql`now()` }).where(eq(s.ingredients.mergedIntoId, source.id)).returning({ id: s.ingredients.id }),
  );
  movedCounts.redirects = redirects.length;

  const createdAliases = await keepNames(tx, source, target, joined);
  // The owner stays on the merged row: the name of a proposal is still only its owner's (§3.4).
  await tx.update(s.ingredients).set({ status: "merged", mergedIntoId: target.id, updatedAt: sql`now()` }).where(eq(s.ingredients.id, source.id));

  const [{ current } = { current: 0 }] = await tx
    .select({ current: sql<number>`count(*)::int` })
    .from(s.recipeIngredients)
    .innerJoin(s.recipes, eq(s.recipes.currentVersionId, s.recipeIngredients.recipeVersionId))
    .where(eq(s.recipeIngredients.ingredientId, source.id));
  const warnings: MergeWarning[] = [
    ...(source.baseDimension && target.baseDimension ? [] : (["dimension_unknown"] as const)),
    ...(target.allergens ? (source.allergens ? [] : (["source_allergens_unknown"] as const)) : (["allergens_unknown"] as const)),
  ];
  const outcome: MergeOutcome = {
    source: toMergeFood(source),
    target: toMergeFood(target),
    moved: movedCounts,
    left: leftCounts,
    conversionConflicts: await conversionConflicts(tx, source.id, target.id),
    recipeLines: current,
    addedAllergens: added.addedAllergens,
    addedMayContain: added.addedMayContain,
    targetAllergens: target.allergens,
    targetMayContain: target.mayContain,
    warnings,
  };
  const own: OwnMergeOutcome | null = usage && {
    source: { id: source.id, name: source.canonicalName },
    target: { id: target.id, name: target.canonicalName },
    usage,
    avoided: avoidedBoth.includes(actor.id)
      ? "both"
      : avoided.some((a) => a.principalId === actor.id)
        ? "source"
        : (await tx.$count(s.avoidedIngredients, and(eq(s.avoidedIngredients.ingredientId, target.id), eq(s.avoidedIngredients.principalId, actor.id))))
          ? "target"
          : "none",
    sameStaples: leftStaples.length ? await tx.$count(s.pantries, and(inArray(s.pantries.id, leftStaples.map((r) => r.pantryId)), pantryVisible(actor.id))) : 0,
    addedAllergens: union(added.addedAllergens, added.addedMayContain),
    dimensionUnknown: !source.baseDimension || !target.baseDimension,
  };
  checkSeen(own ?? outcome, seen);
  const record: MergeRecord = {
    ...(own ? { scope: "own" } : {}),
    before: { status: source.status, ownerPrincipalId: source.ownerPrincipalId, canonicalName: source.canonicalName },
    after: { status: "merged", mergedIntoId: target.id, canonicalName: target.canonicalName },
    into: target.id,
    moved,
    avoided,
    avoidedBoth,
    leftStaples,
    children: children.map((c) => ({ id: c.id, acceptedByParent: c.acceptedByParent })),
    redirects,
    createdAliases,
    target: added,
    lines,
    outcome,
    ...(own ? { own } : {}),
  };
  return { mergeId: await writeAudit(tx, actor.id, MERGE_ACTION, source.id, record), created: true, outcome, ...(own ? { own } : {}) };
}

/** The clock and not the start of the transaction, which may have waited for the locks: the order of the events is the real one. */
async function writeAudit(tx: Tx, actorId: string, action: string, resourceId: string, diff: MergeRecord | UnmergeRecord): Promise<string> {
  const [row] = await tx
    .insert(s.auditEvents)
    .values({ actorPrincipalId: actorId, action, resourceType: "ingredients", resourceId, diff, createdAt: sql`clock_timestamp()` })
    .returning({ id: s.auditEvents.id });
  return row!.id;
}

/**
 * Undo one merge (§3.6 point 5). Call it inside `runMerge`.
 *
 * Only the ingredient of each row goes back, so an edit made meanwhile (a quantity, a threshold) is
 * kept and counted. A row that is no longer where the merge left it is not chased: deleted, moved
 * by someone, or a lot that a later purchase was added to. It stays, and the answer and the audit
 * say so. The recipe lines written meanwhile go to the food they name, or to none if that is unclear. Undoing twice gives the first answer. `seen`: the preview's fingerprint.
 */
export async function undoMerge(tx: Tx, actor: MergeActor, mergeId: string, seen: string | null): Promise<{ outcome: UnmergeOutcome; own?: OwnUnmergeOutcome }> {
  const asOwner = actor.scope === "own";
  const [event] = await tx.select().from(s.auditEvents).where(and(eq(s.auditEvents.id, mergeId), eq(s.auditEvents.action, MERGE_ACTION)));
  if (!event) throw notFound();
  const record = event.diff as MergeRecord;
  if (!madeAs(record, actor)) throw notFound();
  if (asOwner ? event.actorPrincipalId !== actor.id || record.before.ownerPrincipalId !== actor.id : !operatorSees(record.before, actor.id)) throw notFound();
  await lockVocabulary(tx);
  const sourceId = event.resourceId!;
  const targetId = record.into;
  const undone = await tx
    .select({ diff: s.auditEvents.diff })
    .from(s.auditEvents)
    .where(and(eq(s.auditEvents.resourceType, "ingredients"), eq(s.auditEvents.resourceId, sourceId), eq(s.auditEvents.action, UNMERGE_ACTION), sql`${s.auditEvents.diff}->>'mergeId' = ${event.id}`));
  if (undone[0]) {
    const { outcome, own } = undone[0].diff as UnmergeRecord;
    return { outcome, ...(own ? { own } : {}) };
  }

  // When it was, to the microsecond: a Date would cut it, and what came just before would seem later.
  const mergedAt = sql`(select m.created_at from audit_events m where m.id = ${event.id}::uuid)`;
  const movedLots = record.moved.lots.map((r) => r.id);
  // With the packages opened out of them meanwhile, whose rows the merge did not know.
  const originOf = async () => {
    if (movedLots.length === 0) return new Map<string, string>();
    const splits = await tx.execute<{ id: string; root: string }>(sql`
      with recursive opened(id, root) as (
        select a.resource_id, a.diff->>'from' from audit_events a
        where a.resource_type = 'pantry_lots' and a.action = ${LOT_SPLIT_ACTION} and a.diff->>'from' = any(${textArray(movedLots)})
        union
        select a.resource_id, o.root from opened o join audit_events a on a.diff->>'from' = o.id
        where a.resource_type = 'pantry_lots' and a.action = ${LOT_SPLIT_ACTION}
      ) select id, root from opened`);
    return new Map([...splits].filter((x) => !movedLots.includes(x.id)).map((x) => [x.id, x.root]));
  };
  const { going: source, staying: target } = await lockFoods(tx, sourceId, targetId, async () =>
    idsOf(
      await tx.execute(sql`
        select pantry_id as id from pantry_lots where id = any(${uuids([...movedLots, ...(await originOf()).keys()])})
        union select pantry_id from pantry_staples where id = any(${uuids(record.moved.staples.map((r) => r.id))})
        union select id from pantries where id = any(${uuids(record.leftStaples.map((r) => r.pantryId))})`),
    ),
  );
  if (!source) throw new AppError(410, "GONE", `«${record.before.canonicalName}» non c'è più: chi l'aveva proposto ha cancellato l'account. L'unione resta com'è.`);
  if (asOwner) {
    // Approved meanwhile, or merged into a public one: the other half of the pair is not theirs to split.
    const [now] = await tx.select({ owner: s.ingredients.ownerPrincipalId }).from(s.ingredients).where(eq(s.ingredients.id, source.mergedIntoId ?? targetId));
    if (now?.owner !== actor.id) {
      throw new AppError(409, "VERSION_CONFLICT", `«${record.after.canonicalName}» ora è nel catalogo di tutti: questa unione non si può più annullare.`);
    }
  }
  if (source.mergedIntoId !== targetId || !target) {
    throw new AppError(409, "VERSION_CONFLICT", `«${record.after.canonicalName}» è stato a sua volta unito a un altro alimento: annulla prima quell'unione.`, { retryable: true });
  }

  await tx.update(s.ingredients).set({ status: record.before.status, mergedIntoId: null, updatedAt: sql`now()` }).where(eq(s.ingredients.id, sourceId));

  // A purchase added to the lot after the merge was of the food that stays: the two can't be told
  // apart, nor in the packages opened out of it. The clock of the event is read with the pantry
  // locked, as the merge's is, so the order is the real one.
  const opened = await originOf();
  const lotIds = [...movedLots, ...opened.keys()];
  const topped = new Set(
    lotIds.length
      ? idsOf(
          await tx.execute(sql`
            select distinct p->>'lotId' as id from inventory_events e
            cross join lateral jsonb_array_elements(coalesce(e.result->'purchased', '[]'::jsonb)) p
            where e.type = 'purchase' and e.created_at > ${mergedAt}
              and e.pantry_id in (select pantry_id from pantry_lots where id = any(${uuids(lotIds)}))
              and p->>'lotId' = any(${textArray(lotIds)})`),
        )
      : [],
  );
  const mixedRoots = new Set([...topped].map((id) => opened.get(id) ?? id));
  const mixed = (id: string) => mixedRoots.has(opened.get(id) ?? id);
  const left = { avoided: [], children: [], redirects: [] } as unknown as UnmergeRecord["left"];
  const restored = noCounts();
  const leftCounts = noCounts();
  let edited = 0;
  for (const kind of KINDS) {
    const known = record.moved[kind];
    const wanted: MovedRow[] = kind === "lots" ? [...known, ...[...opened.keys()].map((id) => ({ id }))] : known;
    const back = await moveRows(tx, kind, targetId, sourceId, wanted.map((r) => r.id).filter((id) => kind !== "lots" || !mixed(id)));
    const version = new Map(back.map((r) => [r.id, r.version]));
    edited += known.filter((r) => version.has(r.id) && version.get(r.id) !== r.version).length;
    left[kind] = wanted.filter((r) => !version.has(r.id)).map((r) => r.id);
    restored[countOf(kind)] += back.length;
    leftCounts[countOf(kind)] += left[kind].length;
  }
  if (record.createdAliases.length) {
    await tx.delete(s.ingredientAliases).where(and(inArray(s.ingredientAliases.id, record.createdAliases), eq(s.ingredientAliases.ingredientId, targetId)));
  }

  // «Da tenere sempre» on both: marking it again during the merge made one row of the two. Whoever
  // still keeps the one that stayed gets the other back, with its own threshold.
  for (const row of record.leftStaples) {
    if (await tx.$count(s.pantryStaples, and(eq(s.pantryStaples.pantryId, row.pantryId), eq(s.pantryStaples.ingredientId, sourceId)))) continue;
    const again = await tx.execute(sql`
      insert into pantry_staples (pantry_id, ingredient_id, threshold_quantity, threshold_unit, created_by_principal_id)
      select pantry_id, ${sourceId}::uuid, ${row.thresholdQuantity}::numeric, ${row.thresholdUnit}::unit, created_by_principal_id
      from pantry_staples where pantry_id = ${row.pantryId}::uuid and ingredient_id = ${targetId}::uuid
      returning 1`);
    if (again.length) restored.staples++;
    else {
      left.staples.push(row.id);
      leftCounts.staples++;
    }
  }

  for (const a of record.avoided) {
    await tx.execute(sql`
      update avoided_ingredients set ingredient_id = ${sourceId}::uuid
      where principal_id = ${a.principalId}::uuid and ingredient_id = ${targetId}::uuid and created_at::text = ${a.createdAt}`);
  }
  // Who avoided it and wrote their list again with the food that stayed on it, and who chose that one
  // while it stood for both: which of the two they meant can't be known, so they avoid both. If they
  // took it off, it stays off.
  const avoiders = [...record.avoided.map((a) => a.principalId), ...record.avoidedBoth];
  await tx.execute(sql`
    insert into avoided_ingredients (principal_id, ingredient_id)
    select o.principal_id, ${sourceId}::uuid from avoided_ingredients o
    where o.ingredient_id = ${targetId}::uuid
      and (o.principal_id = any(${uuids(avoiders)})
        or (o.created_at > ${mergedAt} and ${record.before.ownerPrincipalId === null ? sql`true` : sql`o.principal_id = ${record.before.ownerPrincipalId}::uuid`}))
    on conflict do nothing`);
  const avoiding = new Set((await tx.select({ id: s.avoidedIngredients.principalId }).from(s.avoidedIngredients).where(eq(s.avoidedIngredients.ingredientId, sourceId))).map((r) => r.id));
  left.avoided = avoiders.filter((id) => !avoiding.has(id));

  // What had been merged into it comes back with it, and with that its allergens: while it was merged
  // the seed wrote on its row only those of the file.
  const redirected = record.redirects.length
    ? idsOf(
        await tx
          .update(s.ingredients)
          .set({ mergedIntoId: sourceId, updatedAt: sql`now()` })
          .where(and(inArray(s.ingredients.id, record.redirects), eq(s.ingredients.mergedIntoId, targetId)))
          .returning({ id: s.ingredients.id }),
      )
    : [];
  left.redirects = record.redirects.filter((id) => !redirected.includes(id));
  restored.redirects = redirected.length;
  leftCounts.redirects = left.redirects.length;
  const allergensOfMerged = (id: string) => tx.select({ allergens: s.ingredients.allergens, mayContain: s.ingredients.mayContain }).from(s.ingredients).where(eq(s.ingredients.mergedIntoId, id));
  const whole = uniteAllergens(source, await allergensOfMerged(sourceId));
  const regained = { allergens: minus(whole.allergens ?? [], source.allergens ?? []), mayContain: minus(whole.mayContain, source.mayContain) };
  if (regained.allergens.length || regained.mayContain.length) await tx.update(s.ingredients).set({ ...whole, updatedAt: sql`now()` }).where(eq(s.ingredients.id, sourceId));

  const parentOf = await loadParents(tx);
  for (const c of record.children) {
    const [child] = await tx.select().from(s.ingredients).where(and(eq(s.ingredients.id, c.id), eq(s.ingredients.parentId, targetId))).for("no key update");
    if (!child || isAncestor(child.id, sourceId, parentOf)) {
      left.children.push(c.id);
      continue;
    }
    await tx
      .update(s.ingredients)
      .set({ parentId: sourceId, acceptedByParent: c.acceptedByParent && accepts(whole, child), updatedAt: sql`now()` })
      .where(eq(s.ingredients.id, child.id));
    parentOf.set(child.id, sourceId);
    restored.children++;
  }
  leftCounts.children = left.children.length;

  // The allergens this merge brought go away, unless the file declares them for this food, or another
  // food merged there brings them too: its own undo will take them. So also those an earlier undo left for that reason.
  const laterUndos = await tx
    .select({ diff: s.auditEvents.diff })
    .from(s.auditEvents)
    .where(and(eq(s.auditEvents.resourceType, "ingredients"), eq(s.auditEvents.action, UNMERGE_ACTION), sql`${s.auditEvents.diff}->>'into' = ${targetId}`, sql`${s.auditEvents.createdAt} > ${mergedAt}`));
  const inherited = laterUndos.map((u) => (u.diff as UnmergeRecord).pending);
  const file = fileAllergensOf(target);
  // As the union would write them on this food, reviewed or not.
  const others = uniteAllergens({ allergens: target.allergens && (file?.allergens ?? []), mayContain: file?.mayContain ?? [] }, await allergensOfMerged(targetId));
  const settle = (brought: Allergen[], now: readonly Allergen[], stillThere: Allergen[]) => {
    const here = brought.filter((a) => now.includes(a));
    return { remove: minus(here, stillThere), wait: here.filter((a) => stillThere.includes(a)) };
  };
  const certain = settle(union(record.target.addedAllergens, ...inherited.map((p) => p.addedAllergens)), target.allergens ?? [], others.allergens ?? []);
  const maybe = settle(union(record.target.addedMayContain, ...inherited.map((p) => p.addedMayContain)), target.mayContain, others.mayContain);
  const parted: Pick<Food, "allergens" | "mayContain"> = { allergens: target.allergens && minus(target.allergens, certain.remove), mayContain: minus(target.mayContain, maybe.remove) };
  const stopped = record.target.stoppedAccepted || inherited.some((p) => p.stoppedAccepted);
  let acceptedAgain = false;
  if (stopped && !target.acceptedByParent && target.parentId) {
    const [parent] = await tx.select().from(s.ingredients).where(eq(s.ingredients.id, target.parentId));
    acceptedAgain = !!parent && accepts(parent, parted);
  }
  if (certain.remove.length || maybe.remove.length || acceptedAgain) {
    await tx
      .update(s.ingredients)
      .set({ ...parted, ...(acceptedAgain ? { acceptedByParent: true } : {}), updatedAt: sql`now()` })
      .where(eq(s.ingredients.id, targetId));
  }
  // Now that both have their own allergens: their children, and the one that comes back itself.
  const unaccepted = await dropUncovered(tx, or(inArray(s.ingredients.parentId, [sourceId, targetId]), eq(s.ingredients.id, sourceId))!);

  // The synonyms that came with the other foods merged there, by their own merges.
  const otherMerges = await tx.execute<{ id: string }>(sql`
    select x.id from audit_events a join ingredients i on i.id::text = a.resource_id and i.merged_into_id = ${targetId}::uuid
    cross join lateral (
      select m->>'id' as id from jsonb_array_elements(a.diff->'moved'->'aliases') m
      union all select c from jsonb_array_elements_text(a.diff->'createdAliases') c
    ) x
    where a.resource_type = 'ingredients' and a.action = ${MERGE_ACTION} and a.diff->>'into' = ${targetId}`);
  const lines = await takeLinesApart(tx, {
    source: { id: sourceId, ownerPrincipalId: source.ownerPrincipalId, isPublic: record.before.status === "approved" && source.ownerPrincipalId === null },
    targetId,
    before: record.lines,
    othersAliases: new Set(idsOf(otherMerges)),
  });

  const outcome: UnmergeOutcome = {
    source: { id: sourceId, name: source.canonicalName },
    target: { id: targetId, name: target.canonicalName },
    restored,
    edited,
    left: leftCounts,
    recipeLines: { restored: lines.restored.length, unclear: lines.unclear.length },
    removedAllergens: certain.remove,
    removedMayContain: maybe.remove,
  };
  const own: OwnUnmergeOutcome | null = asOwner
    ? {
        source: outcome.source,
        target: outcome.target,
        usage: (await foodUsage(tx, actor.id)).get(sourceId) ?? noUsage(),
        staysOnTarget: await stillOn(tx, targetId, actor.id, { lots: left.lots, staples: left.staples }),
        unclearLines: lines.unclear.length,
        avoided: avoiding.has(actor.id),
      }
    : null;
  checkSeen(own ?? outcome, seen);
  await writeAudit(tx, actor.id, UNMERGE_ACTION, sourceId, {
    ...(own ? { scope: "own" as const } : {}),
    mergeId: event.id,
    into: targetId,
    before: { status: "merged", mergedIntoId: targetId },
    after: { status: record.before.status },
    left,
    pending: { addedAllergens: certain.wait, addedMayContain: maybe.wait, stoppedAccepted: stopped && !target.acceptedByParent && !acceptedAgain },
    regained,
    unaccepted,
    lines,
    outcome,
    ...(own ? { own } : {}),
  } satisfies UnmergeRecord);
  return { outcome, ...(own ? { own } : {}) };
}

/** Of the rows an undo did not bring back, the ones the person can still find on the other food. */
async function stillOn(tx: Tx, foodId: string, principalId: string, rows: { lots: string[]; staples: string[] }): Promise<number> {
  const [{ n } = { n: 0 }] = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from (
      select pantry_id from pantry_lots where ingredient_id = ${foodId}::uuid and id = any(${uuids(rows.lots)})
      union all select pantry_id from pantry_staples where ingredient_id = ${foodId}::uuid and id = any(${uuids(rows.staples)})
    ) x join ${s.pantries} on ${s.pantries.id} = x.pantry_id where ${pantryVisible(principalId)}`);
  return n;
}
