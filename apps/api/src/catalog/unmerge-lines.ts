import { isPublicVisibility } from "@boh/contracts";
import { loadMatcherCatalog, resolveWithIndex, schema as s, type Tx } from "@boh/db";
import { buildMatcherIndex, matchKey, unmergedLine, type MatcherIndex } from "@boh/domain";
import { and, asc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";

/**
 * The recipe lines of two foods, for the undo of their merge (docs/algoritmi/alimenti.md §3.6;
 * docs/decisions.md, «Catalogo, passo 9b»).
 *
 * A merge rewrites no line: those on the food that goes keep its id and read as the other. But what
 * is written or linked while it lasts can only name the food that stayed, so after the undo the
 * recipe would lack the allergens of the one that was meant. The merge writes down the lines there
 * were; the undo looks at the others, one by one. Whoever links a line holds the vocabulary
 * (`holdVocabulary`), so none is half way through either operation.
 */

/** What the merge found, by id. */
export interface LinesBefore {
  /** Lines on the food that goes, or on one merged into it. */
  source: string[];
  /** Lines on the food that stays. */
  target: string[];
  /** The private synonyms of the food that stays, before those of the other join them. */
  aliases: string[];
}

export async function linesBeforeMerge(tx: Tx, sourceId: string, targetId: string): Promise<LinesBefore> {
  const ids = async (q: Promise<Array<{ id: string }>>) => (await q).map((r) => r.id);
  const family = (await tx.select({ id: s.ingredients.id }).from(s.ingredients).where(eq(s.ingredients.mergedIntoId, sourceId))).map((r) => r.id);
  return {
    source: await ids(tx.select({ id: s.recipeIngredients.id }).from(s.recipeIngredients).where(inArray(s.recipeIngredients.ingredientId, [sourceId, ...family]))),
    target: await ids(tx.select({ id: s.recipeIngredients.id }).from(s.recipeIngredients).where(eq(s.recipeIngredients.ingredientId, targetId))),
    aliases: await ids(
      tx.select({ id: s.ingredientAliases.id }).from(s.ingredientAliases).where(and(eq(s.ingredientAliases.ingredientId, targetId), isNotNull(s.ingredientAliases.ownerPrincipalId))),
    ),
  };
}

/** For the audit: ids only, never a text. */
export interface LinesApart {
  restored: string[];
  unclear: Array<{ id: string; status: string; method: string | null }>;
  /** The private synonyms a choice taught during the merge: gone to the food that comes back, or deleted. */
  aliases: { moved: string[]; deleted: string[] };
}

export interface ApartArgs {
  source: { id: string; ownerPrincipalId: string | null; isPublic: boolean };
  targetId: string;
  before: LinesBefore;
  /** Synonyms on the food that stays that came with other merges: their own undo takes them. */
  othersAliases: ReadonlySet<string>;
}

/**
 * Call it when the two are apart: statuses, redirects and synonyms already as they will be. Only the
 * match of a line changes, never its text, and no revision is made.
 */
export async function takeLinesApart(tx: Tx, { source, targetId, before, othersAliases }: ApartArgs): Promise<LinesApart> {
  const out: LinesApart = { restored: [], unclear: [], aliases: { moved: [], deleted: [] } };
  // Somebody's private food is in nobody else's recipes: for them the line was always of the other.
  if (!source.isPublic && !source.ownerPrincipalId) return out;
  const mine = <T extends { owner: string | null }>(rows: T[]) => (source.isPublic ? rows : rows.filter((r) => r.owner === source.ownerPrincipalId));

  const family = await tx
    .select({ id: s.ingredients.id, into: s.ingredients.mergedIntoId, name: s.ingredients.canonicalName, plural: s.ingredients.pluralName, owner: s.ingredients.ownerPrincipalId })
    .from(s.ingredients)
    .where(or(inArray(s.ingredients.id, [source.id, targetId]), inArray(s.ingredients.mergedIntoId, [source.id, targetId])));
  const sideOf = new Map(family.map((f) => [f.id, f.id === source.id || f.into === source.id ? ("source" as const) : ("target" as const)]));
  const aliases = await tx
    .select({ id: s.ingredientAliases.id, text: s.ingredientAliases.aliasNormalized, food: s.ingredientAliases.ingredientId, owner: s.ingredientAliases.ownerPrincipalId })
    .from(s.ingredientAliases)
    .where(and(inArray(s.ingredientAliases.ingredientId, [...sideOf.keys()]), eq(s.ingredientAliases.status, "approved")));

  // What a choice taught during the merge says nothing: it was made when the two were one.
  const known = new Set(before.aliases);
  const learned = new Set(aliases.filter((a) => a.owner && a.food === targetId && !known.has(a.id) && !othersAliases.has(a.id)).map((a) => a.id));
  /** Side and key → whose name it is: null, everybody's. */
  const names = { source: new Map<string, Set<string | null>>(), target: new Map<string, Set<string | null>>() };
  const name = (food: string, text: string | null, owner: string | null) => {
    const key = text && matchKey(text);
    if (!key) return;
    const of = names[sideOf.get(food)!];
    of.set(key, (of.get(key) ?? new Set()).add(owner));
  };
  for (const f of family) for (const text of [f.name, f.plural]) name(f.id, text, f.owner);
  for (const a of aliases) if (!learned.has(a.id)) name(a.food, a.text, a.owner);
  const isNameOf = (side: "source" | "target", text: string, owner: string | null) => {
    const owners = names[side].get(matchKey(text));
    return !!owners && (owners.has(null) || (owner !== null && owners.has(owner)));
  };

  // First the synonyms, or the next recipe would read the line as before: the matcher trusts them.
  for (const a of mine(aliases.filter((x) => learned.has(x.id)))) {
    const [ofSource, ofTarget] = [isNameOf("source", a.text, a.owner), isNameOf("target", a.text, a.owner)];
    if (ofTarget && !ofSource) continue;
    const moved = ofSource && !ofTarget
      ? await tx.execute(sql`
          update ingredient_aliases m set ingredient_id = ${source.id}::uuid where m.id = ${a.id}::uuid
            and not exists (select 1 from ingredient_aliases o where o.ingredient_id = ${source.id}::uuid and o.alias_normalized = m.alias_normalized and o.owner_principal_id = m.owner_principal_id)
          returning 1`)
      : [];
    if (moved.length) out.aliases.moved.push(a.id);
    else {
      await tx.delete(s.ingredientAliases).where(eq(s.ingredientAliases.id, a.id));
      out.aliases.deleted.push(a.id);
    }
  }

  const l = s.recipeIngredients;
  const there = new Set(before.target);
  const onTarget = await tx
    .select({ line: l, recipeId: s.recipes.id, owner: s.recipes.ownerPrincipalId, visibility: s.recipes.visibility })
    .from(l)
    .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, l.recipeVersionId))
    .innerJoin(s.recipes, eq(s.recipes.id, s.recipeVersions.recipeId))
    .where(eq(l.ingredientId, targetId))
    .orderBy(asc(l.id))
    .for("update", { of: l });
  const lines = mine(onTarget.filter((r) => !there.has(r.line.id)));
  if (lines.length === 0) return out;

  // What the same words named in the last revision from before the merge.
  const past = await tx
    .select({ id: l.id, name: l.name, food: l.ingredientId, recipeId: s.recipeVersions.recipeId, revision: s.recipeVersions.revision })
    .from(l)
    .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, l.recipeVersionId))
    .where(and(inArray(s.recipeVersions.recipeId, [...new Set(lines.map((r) => r.recipeId))]), inArray(l.ingredientId, [...sideOf.keys()])));
  const last = new Map<string, { revision: number; source: boolean; target: boolean }>();
  const changed = new Set(lines.map((r) => r.line.id));
  const pastKey = (recipeId: string, text: string) => `${recipeId} ${matchKey(text)}`;
  for (const p of past.filter((x) => !changed.has(x.id)).sort((a, b) => b.revision - a.revision)) {
    const key = pastKey(p.recipeId, p.name);
    const seen = last.get(key) ?? { revision: p.revision, source: false, target: false };
    if (seen.revision !== p.revision) continue;
    seen[sideOf.get(p.food!)!] = true;
    last.set(key, seen);
  }
  const wasSource = new Set(before.source);

  const indexes = new Map<string, MatcherIndex>();
  const read = async (r: (typeof lines)[number]): Promise<"source" | "target" | null> => {
    const publicRecipe = isPublicVisibility(r.visibility);
    const key = `${publicRecipe} ${r.owner}`;
    let index = indexes.get(key);
    if (!index) indexes.set(key, (index = buildMatcherIndex(await loadMatcherCatalog(tx, r.owner, { publicRecipe }))));
    const [m] = resolveWithIndex(index, [r.line]);
    if (m?.status !== "inferred") return null;
    return m.ingredient?.id === source.id ? "source" : m.ingredient?.id === targetId ? "target" : null;
  };
  for (const r of lines) {
    const was = last.get(pastKey(r.recipeId, r.line.name));
    // The line itself was on the food that comes back: somebody confirmed it while it read as the other.
    const itself = wasSource.has(r.line.id);
    const decided = unmergedLine({
      sourceName: isNameOf("source", r.line.name, r.owner),
      targetName: isNameOf("target", r.line.name, r.owner),
      before: itself ? { source: true, target: false } : { source: was?.source ?? false, target: was?.target ?? false },
    });
    const goes = decided === "ask_matcher" ? ((await read(r)) ?? "unclear") : decided;
    if (goes === "target") continue;
    // A public recipe names public foods only (§3.4).
    if (goes === "source" && (source.isPublic || !isPublicVisibility(r.visibility))) out.restored.push(r.line.id);
    else out.unclear.push({ id: r.line.id, status: r.line.resolutionStatus, method: r.line.matchMethod });
  }
  const settled = { reviewCandidateIds: null, reviewMarkedAt: null };
  if (out.restored.length) await tx.update(l).set({ ingredientId: source.id, ...settled }).where(inArray(l.id, out.restored));
  if (out.unclear.length) {
    await tx.update(l).set({ ingredientId: null, resolutionStatus: "unresolved", matchMethod: null, ...settled }).where(inArray(l.id, out.unclear.map((x) => x.id)));
  }
  return out;
}
