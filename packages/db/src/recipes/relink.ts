import { buildMatcherIndex, type LineInput, MATCHER_VERSION, type MatcherIndex, type LineReading, type RelinkAction, relinkLine, rereadLine, type RereadResult } from "@boh/domain";
import { PUBLIC_VISIBILITIES } from "@boh/contracts";
import { and, asc, eq, gt, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type { Database, Tx } from "../client.ts";
import { holdVocabulary, loadEffectiveIngredients, UNMERGE_ACTION } from "../ingredients.ts";
import * as s from "../schema.ts";
import { type LineResolution, loadMatcherCatalog, resolveWithIndex } from "./resolve.ts";

/**
 * The job that re-reads saved lines when the catalogue improves (docs/algoritmi/alimenti.md
 * §6.8, §10 step 8; decision 10). It reads the current revision of every recipe with the matcher
 * of today and applies `relinkLine`:
 *
 * - an unrecognised line with one sure match gets it;
 * - a line matched without asking that would now go elsewhere keeps its ingredient and is marked
 *   «da rivedere» for the recipe's owner;
 * - a line a person confirmed is never touched;
 * - a line saved without its amount because the reader did not understand it («cipolle 1») gets the
 *   amount, name and note of today's reading of its text (`rereadLine`), only while it is still what
 *   the old reader left; it is then matched as it now reads.
 *
 * The text itself (`raw_text`) never changes, and no revision is created. A public recipe is read with
 * public aliases and ingredients only; a private one as its owner reads it. Without `apply` it only
 * counts (the trial run of §10 step 8): nothing is written. Counts carry no ids, names or text.
 */

export interface RelinkCounts {
  /** Recipes and lines read (current revisions only). */
  recipes: number;
  lines: number;
  /** Confirmed by a person: never touched. */
  confirmed: number;
  /** Unrecognised lines that got their one sure ingredient. */
  linked: number;
  /** Lines marked «da rivedere», or whose proposals changed. */
  marked: number;
  /** Marks removed because the matcher agrees again with the stored ingredient. */
  cleared: number;
  /** Lines that got their amount back from their text; they may also be among the ones above. */
  reread: number;
  /** Left as they were. */
  unchanged: number;
}

export interface RelinkOptions {
  /** false: count only, write nothing (the default). */
  apply?: boolean;
  /** Recipes read per round trip. */
  pageSize?: number;
  now?: Date;
}

export const RELINK_AUDIT_ACTION = "catalog.relink";

interface Decision {
  row: Row;
  /** What the text of the line says today, when it was saved without its amount. */
  reading: LineReading | null;
  action: RelinkAction;
}

interface Row {
  lineId: string;
  recipeId: string;
  owner: string | null;
  visibility: (typeof s.recipeVisibility.enumValues)[number];
  rawText: string;
  name: string;
  quantityKind: LineInput["quantityKind"];
  quantityMin: string | null;
  quantityMax: string | null;
  unit: LineInput["unit"];
  unitText: string | null;
  preparationNote: string | null;
  scaling: LineReading["scaling"];
  optional: boolean;
  ingredientId: string | null;
  status: "confirmed" | "inferred" | "unresolved";
  reviewCandidateIds: string[] | null;
}

const toReread = (r: LineResolution): RereadResult => ({
  status: r.status === "inferred" ? "inferred" : "unresolved",
  ingredientId: r.status === "inferred" ? (r.ingredient?.id ?? null) : null,
  method: r.method,
  candidateIds: r.candidates.map((c) => c.id),
});

export async function relinkRecipeLines(db: Database, options: RelinkOptions = {}): Promise<RelinkCounts> {
  const apply = options.apply ?? false;
  const pageSize = options.pageSize ?? 200;
  const now = options.now ?? new Date();
  const counts: RelinkCounts = { recipes: 0, lines: 0, confirmed: 0, linked: 0, marked: 0, cleared: 0, reread: 0, unchanged: 0 };

  const undone = await undoneMerges(db);
  // One catalogue for public recipes and for owners without private names; one per owner who has some.
  const withPrivate = new Set(
    (
      await db.execute<{ owner: string }>(sql`
        select owner_principal_id as owner from ${s.ingredientAliases} where owner_principal_id is not null
        union select owner_principal_id from ${s.ingredients} where owner_principal_id is not null`)
    ).map((r) => r.owner),
  );
  const indexes = new Map<string, MatcherIndex>();
  const indexFor = async (principal: string | null, publicRecipe: boolean): Promise<MatcherIndex> => {
    const own = principal !== null && withPrivate.has(principal);
    const key = own ? `${publicRecipe ? "public:" : ""}${principal}` : "public";
    let index = indexes.get(key);
    if (!index) {
      index = buildMatcherIndex(await loadMatcherCatalog(db, own ? principal : null, { publicRecipe }));
      indexes.set(key, index);
    }
    return index;
  };

  let after: string | null = null;
  for (;;) {
    const page: Array<{ id: string }> = await db
      .select({ id: s.recipes.id })
      .from(s.recipes)
      .where(after ? and(isNotNull(s.recipes.currentVersionId), gt(s.recipes.id, after)) : isNotNull(s.recipes.currentVersionId))
      .orderBy(asc(s.recipes.id))
      .limit(pageSize);
    if (page.length === 0) break;
    after = page[page.length - 1]!.id;
    counts.recipes += page.length;

    const rows: Row[] = await db
      .select({
        lineId: s.recipeIngredients.id,
        recipeId: s.recipes.id,
        owner: s.recipes.ownerPrincipalId,
        visibility: s.recipes.visibility,
        rawText: s.recipeIngredients.rawText,
        name: s.recipeIngredients.name,
        quantityKind: s.recipeIngredients.quantityKind,
        quantityMin: s.recipeIngredients.quantityMin,
        quantityMax: s.recipeIngredients.quantityMax,
        unit: s.recipeIngredients.unit,
        unitText: s.recipeIngredients.unitText,
        preparationNote: s.recipeIngredients.preparationNote,
        scaling: s.recipeIngredients.scaling,
        optional: s.recipeIngredients.optional,
        ingredientId: s.recipeIngredients.ingredientId,
        status: s.recipeIngredients.resolutionStatus,
        reviewCandidateIds: s.recipeIngredients.reviewCandidateIds,
      })
      .from(s.recipes)
      .innerJoin(s.recipeIngredients, eq(s.recipeIngredients.recipeVersionId, s.recipes.currentVersionId))
      .where(inArray(s.recipes.id, page.map((p) => p.id)))
      .orderBy(asc(s.recipes.id), asc(s.recipeIngredients.position));
    counts.lines += rows.length;

    // Group by how the recipe is read: public ones by everyone, private ones by their owner.
    const groups = new Map<string, { principal: string | null; owner: string | null; publicRecipe: boolean; rows: Row[] }>();
    for (const r of rows) {
      if (r.status === "confirmed") {
        counts.confirmed++;
        continue;
      }
      const publicRecipe = (PUBLIC_VISIBILITIES as readonly string[]).includes(r.visibility);
      const principal = publicRecipe ? null : r.owner;
      const key = publicRecipe ? `public:${r.owner ?? ""}` : `private:${r.owner ?? ""}`;
      const g = groups.get(key) ?? { principal, owner: r.owner, publicRecipe, rows: [] };
      g.rows.push(r);
      groups.set(key, g);
    }

    // Decide first (reads only), then write the page in one transaction with its audit event: a
    // run that fails half-way has recorded every line it changed, and a retry goes on from there.
    const decided: Decision[] = [];
    for (const g of groups.values()) {
      const readings = g.rows.map((r) => rereadLine(r));
      const input = g.rows.map((r, i): LineInput => {
        const l = readings[i] ?? r;
        return {
          rawText: r.rawText, name: l.name, quantityKind: l.quantityKind, quantityMin: l.quantityMin, quantityMax: l.quantityMax,
          unit: l.unit, unitText: l.unitText, preparationNote: l.preparationNote, optional: r.optional,
        };
      });
      const results = resolveWithIndex(await indexFor(g.principal, g.publicRecipe), input);
      const stored = await loadEffectiveIngredients(db, g.rows.flatMap((r) => (r.ingredientId ? [r.ingredientId] : [])), g.principal);
      // A public recipe saved with its author's private names (§3.4: they still point at public
      // ingredients): a line the author's reading still gives is not «elsewhere».
      let authorResults: LineResolution[] | null = null;
      const authorReading = async (): Promise<LineResolution[]> => {
        authorResults ??= resolveWithIndex(await indexFor(g.owner, true), input);
        return authorResults;
      };

      for (const [i, r] of g.rows.entries()) {
        const storedId = r.ingredientId ? (stored.get(r.ingredientId)?.id ?? null) : null;
        const line = { status: r.status, hasIngredient: r.ingredientId !== null, ingredientId: storedId, reviewCandidateIds: r.reviewCandidateIds };
        let action: RelinkAction = relinkLine(line, toReread(results[i]!));
        if (action.kind === "review" && g.publicRecipe && g.owner && withPrivate.has(g.owner)) {
          const byAuthor = relinkLine(line, toReread((await authorReading())[i]!));
          if (byAuthor.kind === "keep" || byAuthor.kind === "clear") action = byAuthor;
        }
        const reading = readings[i]!;
        if (action.kind === "keep" && !reading) counts.unchanged++;
        else decided.push({ row: r, reading, action });
      }
    }

    const done = apply ? await writePage(db, decided, now, undone) : decided;
    counts.unchanged += decided.length - done.length;
    for (const { reading, action } of done) {
      if (reading) counts.reread++;
      if (action.kind === "link") counts.linked++;
      else if (action.kind === "review") counts.marked++;
      else if (action.kind === "clear") counts.cleared++;
    }
    if (page.length < pageSize) break;
  }
  return counts;
}

/** How many merges were undone so far: with one more, the catalogue read before is of another shape. */
const undoneMerges = (db: Database | Tx) => db.$count(s.auditEvents, eq(s.auditEvents.action, UNMERGE_ACTION));

/**
 * One page in one transaction: the guarded updates and, when something changed, one audit event
 * with the lines it changed (§3.6, «scriverlo nel registro»), so a bad run can be undone by hand.
 * Returns what was actually written. When a merge was undone since the catalogue was read, no line is
 * linked: it could go to the food that stayed instead of the one that came back. The next run does it.
 */
async function writePage(db: Database, decided: Decision[], now: Date, undone: number): Promise<Decision[]> {
  if (decided.length === 0) return [];
  return db.transaction(async (tx) => {
    await holdVocabulary(tx);
    const stale = (await undoneMerges(tx)) !== undone;
    const done: Decision[] = [];
    for (const d of decided) {
      // Somebody changed the line meanwhile: what was decided on it no longer holds.
      if (d.reading && !(await writeReading(tx, d.row, d.reading))) continue;
      const acted = !(stale && d.action.kind === "link") && (await write(tx, d.row, d.action, now));
      if (d.reading || acted) done.push(acted ? d : { ...d, action: { kind: "keep" } });
    }
    if (done.length) {
      const linked: Array<{ line: string; ingredient: string; method: string }> = [];
      const marked: Array<{ line: string; ingredient: string | null; candidates: string[] }> = [];
      const cleared: string[] = [];
      // Amounts only: the words are in the line's own text, and the log outlives a deleted recipe.
      const reread: Array<{ line: string; was: Row["quantityKind"] } & Pick<LineReading, "quantityKind" | "quantityMin" | "quantityMax" | "unit" | "unitText">> = [];
      for (const { row, reading, action } of done) {
        if (reading) {
          const { quantityKind, quantityMin, quantityMax, unit, unitText } = reading;
          reread.push({ line: row.lineId, was: row.quantityKind, quantityKind, quantityMin, quantityMax, unit, unitText });
        }
        if (action.kind === "link") linked.push({ line: row.lineId, ingredient: action.ingredientId, method: action.method });
        else if (action.kind === "review") marked.push({ line: row.lineId, ingredient: row.ingredientId, candidates: action.candidateIds });
        else if (action.kind === "clear") cleared.push(row.lineId);
      }
      await tx.insert(s.auditEvents).values({
        actorPrincipalId: null,
        action: RELINK_AUDIT_ACTION,
        resourceType: "recipe_ingredients",
        resourceId: null,
        diff: { matcherVersion: MATCHER_VERSION, linked, marked, cleared, reread },
      });
    }
    return done;
  });
}

/** Today's reading of the line, guarded like `write`: every value it replaces must still be the one that was read. */
async function writeReading(db: Tx, r: Row, reading: LineReading): Promise<boolean> {
  const t = s.recipeIngredients;
  const rows = await db
    .update(t)
    .set(reading)
    .where(
      and(
        eq(t.id, r.lineId),
        eq(t.resolutionStatus, r.status),
        ne(t.resolutionStatus, "confirmed"),
        eq(t.rawText, r.rawText),
        eq(t.name, r.name),
        eq(t.quantityKind, r.quantityKind),
        eq(t.scaling, r.scaling),
        isNull(t.quantityMin),
        isNull(t.quantityMax),
        isNull(t.unit),
        isNull(t.unitText),
        r.preparationNote === null ? isNull(t.preparationNote) : eq(t.preparationNote, r.preparationNote),
        r.ingredientId === null ? isNull(t.ingredientId) : eq(t.ingredientId, r.ingredientId),
        sql`exists (select 1 from ${s.recipes} where ${s.recipes.currentVersionId} = ${t.recipeVersionId})`,
      ),
    )
    .returning({ id: t.id });
  return rows.length > 0;
}

/**
 * One guarded update: the row must still be as it was read and still in the recipe's current
 * revision, so a person's choice or a new revision saved meanwhile (or another run) always wins.
 * Returns whether the row changed.
 */
async function write(db: Tx, r: Row, action: RelinkAction, now: Date): Promise<boolean> {
  const t = s.recipeIngredients;
  const current = sql`exists (select 1 from ${s.recipes} where ${s.recipes.currentVersionId} = ${t.recipeVersionId})`;
  switch (action.kind) {
    case "keep":
      return false;
    case "link": {
      const rows = await db
        .update(t)
        .set({ ingredientId: action.ingredientId, resolutionStatus: "inferred", matchMethod: action.method, matcherVersion: MATCHER_VERSION, reviewCandidateIds: null, reviewMarkedAt: null })
        .where(and(eq(t.id, r.lineId), eq(t.resolutionStatus, "unresolved"), isNull(t.ingredientId), current))
        .returning({ id: t.id });
      return rows.length > 0;
    }
    case "review": {
      const rows = await db
        .update(t)
        .set({ reviewCandidateIds: action.candidateIds, reviewMarkedAt: now })
        .where(
          and(
            eq(t.id, r.lineId),
            eq(t.resolutionStatus, "inferred"),
            eq(t.ingredientId, r.ingredientId!),
            sql`${t.reviewCandidateIds} is distinct from ${sql.param(action.candidateIds, t.reviewCandidateIds)}`,
            current,
          ),
        )
        .returning({ id: t.id });
      return rows.length > 0;
    }
    case "clear": {
      const rows = await db
        .update(t)
        .set({ reviewCandidateIds: null, reviewMarkedAt: null })
        .where(and(eq(t.id, r.lineId), ne(t.resolutionStatus, "confirmed"), isNotNull(t.reviewMarkedAt), current))
        .returning({ id: t.id });
      return rows.length > 0;
    }
  }
}
