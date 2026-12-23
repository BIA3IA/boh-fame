import type { ProductDoubt } from "@boh/contracts";
import { buildProductIndex, matchProduct, PRODUCT_MATCHER_VERSION, type ProductInput, type ProductMatch } from "@boh/domain";
import { and, asc, count, countDistinct, desc, eq, gt, ilike, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import type { Database, Tx } from "../client.ts";
import { effectiveIngredients, holdVocabulary } from "../ingredients.ts";
import { loadMatcherCatalog } from "../recipes/resolve.ts";
import * as s from "../schema.ts";

/**
 * The public ingredient of a loaded product, and who decided it (docs/algoritmi/prodotti.md §3).
 *
 * The link itself is the product's public row in `product_matches`. Who made it is in
 * `products.attributes.match`, without the ingredient: a merge moves the links, never what is
 * inside a JSON. A link with nothing recorded is older than this and was made by the caller's key.
 */

type Db = Database | Tx;

/** `auto`: from the name. `caller`: from the key sent with it. `person`: the owner, on the operator page. */
export type ProductMatchBy = "auto" | "caller" | "person";
/** `doubt`: not linked, with foods to propose. `none`: not linked, nothing to propose (or refused, when a person said so). */
export type ProductMatchOutcome = "linked" | "doubt" | "none";
export interface ProductMark {
  by: ProductMatchBy;
  outcome: ProductMatchOutcome;
}

export interface ProductLink {
  mark: ProductMark | null;
  /** The approved public ingredient it is linked to, as it reads now (merges followed). Null: no cost uses it. */
  ingredientId: string | null;
}

export function productMarkOf(attributes: unknown): ProductMark | null {
  const m = (attributes as { match?: Partial<ProductMark> } | null)?.match;
  return m?.by && m.outcome ? { by: m.by, outcome: m.outcome } : null;
}

const markBy = sql<ProductMatchBy | null>`${s.products.attributes} -> 'match' ->> 'by'`;
const markOutcome = sql<ProductMatchOutcome | null>`${s.products.attributes} -> 'match' ->> 'outcome'`;
/** Loaded products waiting for a person: the review queue. One that no store sells any more has nothing to decide. */
const productInDoubt = and(
  eq(s.products.scope, "public"),
  sql`${markOutcome} = 'doubt'`,
  sql`exists (select 1 from ${s.priceObservations} where ${s.priceObservations.productId} = ${s.products.id})`,
)!;

/** How the products are linked now. Lock their rows first when the answer decides a write. */
export async function loadProductLinks(db: Db, productIds: readonly string[]): Promise<Map<string, ProductLink>> {
  const ids = [...new Set(productIds)];
  if (ids.length === 0) return new Map();
  const products = await db.select({ id: s.products.id, attributes: s.products.attributes }).from(s.products).where(inArray(s.products.id, ids));
  const eff = effectiveIngredients(null);
  const links = await db
    .select({ productId: s.productMatches.productId, ingredientId: eff.id })
    .from(s.productMatches)
    .innerJoin(eff, eq(eff.sourceId, s.productMatches.ingredientId))
    .where(and(inArray(s.productMatches.productId, ids), eq(s.productMatches.status, "approved"), isNull(s.productMatches.ownerPrincipalId)))
    .orderBy(asc(s.productMatches.createdAt), asc(s.productMatches.id));
  const linked = new Map<string, string>();
  for (const l of links) if (!linked.has(l.productId)) linked.set(l.productId, l.ingredientId);
  return new Map(products.map((p) => [p.id, { mark: productMarkOf(p.attributes), ingredientId: linked.get(p.id) ?? null }]));
}

// ---------------------------------------------------------------------------
// The names

export interface ProductProposal {
  id: string;
  key: string;
  name: string;
  why: ProductDoubt;
}

export interface ProductMatcher {
  match(input: ProductInput): ProductMatch;
  /** The foods to propose when nothing is linked; a sure one is among them as `same_name`. */
  proposals(match: ProductMatch): ProductProposal[];
  food(id: string): { key: string; name: string } | null;
}

/** The public catalogue as the product matcher reads it. Inside a transaction, after `holdVocabulary`. */
export async function loadProductMatcher(db: Db): Promise<ProductMatcher> {
  const catalog = await loadMatcherCatalog(db, null);
  const index = buildProductIndex(catalog);
  const foods = new Map(catalog.ingredients.map((i) => [i.id, { key: i.key, name: i.name }]));
  // The same product comes once per store. JSON would write a brand nobody sent as null, which is another case.
  const seen = new Map<string, ProductMatch>();
  return {
    match(input) {
      const key = JSON.stringify([input.name, input.brand === undefined ? 0 : input.brand, input.amount, input.unit, input.multipack, input.variableWeight, input.category ?? null]);
      let m = seen.get(key);
      if (!m) seen.set(key, (m = matchProduct(index, input)));
      return m;
    },
    proposals(match) {
      const all: Array<{ id: string; why: ProductDoubt }> = match.ingredientId ? [{ id: match.ingredientId, why: "same_name" }] : match.candidates;
      return all.flatMap(({ id, why }) => {
        const food = foods.get(id);
        return food ? [{ id, ...food, why }] : [];
      });
    },
    food: (id) => foods.get(id) ?? null,
  };
}

/** What the matcher reads of a stored product. */
const inputColumns = {
  name: s.products.name,
  brand: s.products.brand,
  noBrand: s.products.noBrand,
  netQuantity: s.products.netQuantity,
  netUnit: s.products.netUnit,
  usableQuantity: s.products.usableQuantity,
  usableUnit: s.products.usableUnit,
  multipackCount: s.products.multipackCount,
  variableWeight: s.products.variableWeight,
  /** The shop's own category, kept with the product so a relink reads what the load read. */
  category: sql<string | null>`${s.products.attributes} ->> 'category'`,
};
type StoredProduct = Pick<typeof s.products.$inferSelect, Exclude<keyof typeof inputColumns, "category">> & { category: string | null };

/** A stored product as the matcher reads it: the same as when it was sent. */
const productInputOf = (p: StoredProduct): ProductInput => ({
  name: p.name,
  brand: p.brand ?? (p.noBrand ? null : undefined),
  ...(p.netQuantity !== null && p.netUnit !== null ? { amount: Number(p.netQuantity), unit: p.netUnit } : { amount: Number(p.usableQuantity), unit: p.usableUnit }),
  multipack: p.multipackCount,
  variableWeight: p.variableWeight,
  category: p.category,
});

// ---------------------------------------------------------------------------
// The decision

/**
 * What the name may change of a link (docs/algoritmi/prodotti.md §3): the link after it. A choice of
 * the caller or of a person stays as it is, and so does a person's «Nessuno di questi»; one whose
 * food is no longer in the catalogue is nobody's choice any more.
 */
export function linkByName(now: ProductLink, match: ProductMatch): ProductLink {
  if (now.mark?.by === "person" && now.mark.outcome === "none") return now;
  if (now.ingredientId !== null && now.mark?.by !== "auto") return now;
  if (match.ingredientId) return { mark: { by: "auto", outcome: "linked" }, ingredientId: match.ingredientId };
  return { mark: { by: "auto", outcome: match.candidates.length ? "doubt" : "none" }, ingredientId: null };
}

const sameMark = (a: ProductMark | null, b: ProductMark | null) => a?.by === b?.by && a?.outcome === b?.outcome;

/** Writes what differs between the two. The product's row must be locked, and the vocabulary held. */
export async function writeProductLink(tx: Tx, productId: string, before: ProductLink, after: ProductLink): Promise<void> {
  if (after.ingredientId !== before.ingredientId) {
    const own = and(eq(s.productMatches.productId, productId), isNull(s.productMatches.ownerPrincipalId));
    await tx.delete(s.productMatches).where(after.ingredientId ? and(own, ne(s.productMatches.ingredientId, after.ingredientId)) : own);
    if (after.ingredientId) {
      await tx
        .insert(s.productMatches)
        .values({ productId, ingredientId: after.ingredientId, status: "approved", scope: "public", ownerPrincipalId: null })
        .onConflictDoUpdate({ target: [s.productMatches.productId, s.productMatches.ingredientId, s.productMatches.ownerPrincipalId], set: { status: "approved" } });
    }
  }
  if (after.mark && !sameMark(before.mark, after.mark)) {
    await tx
      .update(s.products)
      .set({ attributes: sql`${s.products.attributes} || ${JSON.stringify({ match: after.mark })}::jsonb` })
      .where(eq(s.products.id, productId));
  }
}

// ---------------------------------------------------------------------------
// The daily re-reading

export interface RelinkProductsCounts {
  /** Loaded products read: not those a person refused, nor those sent with a key we don't know. */
  products: number;
  /** Not linked before, now sure. */
  linked: number;
  /** Linked by name to a food, now surely another one. */
  moved: number;
  /** Linked by name, no longer sure. */
  unlinked: number;
  /** The link, or its absence, is as before. */
  unchanged: number;
  /** Of all the products read, those left in the review queue. */
  doubtful: number;
}

export const RELINK_PRODUCTS_AUDIT_ACTION = "catalog.relink_products";

/**
 * Reads the loaded products again with the catalogue of today, like `relinkRecipeLines` does for the
 * recipes (docs/algoritmi/prodotti.md §5). Only what the name decided changes. Without `apply` it
 * counts and writes nothing. One transaction per page, with one audit event when a link changed.
 */
export async function relinkProducts(db: Database, options: { apply?: boolean; pageSize?: number } = {}): Promise<RelinkProductsCounts> {
  const apply = options.apply ?? false;
  const pageSize = options.pageSize ?? 500;
  const counts: RelinkProductsCounts = { products: 0, linked: 0, moved: 0, unlinked: 0, unchanged: 0, doubtful: 0 };

  let after: string | null = null;
  for (;;) {
    const from: string | null = after;
    // The ids first: a row skipped below because someone holds it must not end the run.
    const page: Array<{ id: string }> = await db
      .select({ id: s.products.id })
      .from(s.products)
      .innerJoin(s.priceProviders, eq(s.priceProviders.id, s.products.providerId))
      .where(
        and(
          inArray(s.priceProviders.key, ["ingest", "chain-lists"]),
          eq(s.products.scope, "public"),
          sql`(coalesce(${markBy}, 'auto') = 'auto' or ${markOutcome} = 'linked')`,
          from ? gt(s.products.id, from) : undefined,
        ),
      )
      .orderBy(asc(s.products.id))
      .limit(pageSize);
    if (page.length === 0) break;
    after = page[page.length - 1]!.id;
    await db.transaction(async (tx) => {
      await holdVocabulary(tx);
      const select = tx
        .select({ id: s.products.id, ...inputColumns })
        .from(s.products)
        .where(inArray(s.products.id, page.map((p) => p.id)))
        .orderBy(asc(s.products.id));
      // Skipped, not waited for: a load locks its products in the order of their `externalId`, not in ours.
      const rows = apply ? await select.for("update", { skipLocked: true }) : await select;
      const links = await loadProductLinks(tx, rows.map((r) => r.id));
      const matcher = await loadProductMatcher(tx);
      const linked: Array<{ product: string; ingredient: string }> = [];
      const moved: Array<{ product: string; from: string; to: string }> = [];
      const unlinked: Array<{ product: string; from: string }> = [];
      for (const r of rows) {
        const before = links.get(r.id)!;
        // A key or a refusal that came after the page was read.
        if (before.ingredientId === null && before.mark && before.mark.by !== "auto" && before.mark.outcome !== "linked") continue;
        counts.products++;
        const next = linkByName(before, matcher.match(productInputOf(r)));
        if (next.mark?.outcome === "doubt") counts.doubtful++;
        if (next.ingredientId === before.ingredientId) counts.unchanged++;
        else if (before.ingredientId === null) linked.push({ product: r.id, ingredient: next.ingredientId! });
        else if (next.ingredientId === null) unlinked.push({ product: r.id, from: before.ingredientId });
        else moved.push({ product: r.id, from: before.ingredientId, to: next.ingredientId });
        if (apply) await writeProductLink(tx, r.id, before, next);
      }
      counts.linked += linked.length;
      counts.moved += moved.length;
      counts.unlinked += unlinked.length;
      if (apply && linked.length + moved.length + unlinked.length > 0) {
        await tx.insert(s.auditEvents).values({
          actorPrincipalId: null,
          action: RELINK_PRODUCTS_AUDIT_ACTION,
          resourceType: "products",
          resourceId: null,
          diff: { matcherVersion: PRODUCT_MATCHER_VERSION, linked, moved, unlinked },
        });
      }
    });
    if (page.length < pageSize) break;
  }
  return counts;
}

// ---------------------------------------------------------------------------
// The review queue

export interface ProductInDoubt {
  id: string;
  name: string;
  brand: string | null;
  packageLabel: string;
  stores: number;
  proposals: ProductProposal[];
}

/** In how many stores each of these products has a price. */
const storesOf = (db: Database, which: SQL) => {
  const priced = db
    .select({ productId: s.priceObservations.productId, stores: countDistinct(s.priceObservations.contextId).as("stores") })
    .from(s.priceObservations)
    .where(inArray(s.priceObservations.productId, db.select({ id: s.products.id }).from(s.products).where(which)))
    .groupBy(s.priceObservations.productId)
    .as("priced");
  return { priced, stores: sql<number>`coalesce(${priced.stores}, 0)`.mapWith(Number) };
};

/** The products waiting for a person, those with a price in more stores first. */
export async function loadProductsInDoubt(db: Database, limit: number): Promise<{ total: number; items: ProductInDoubt[] }> {
  const [total] = await db.select({ n: count() }).from(s.products).where(productInDoubt);
  if (!total?.n || limit === 0) return { total: total?.n ?? 0, items: [] };
  const { priced, stores } = storesOf(db, productInDoubt);
  const rows = await db
    .select({ id: s.products.id, packageLabel: s.products.packageLabel, stores, ...inputColumns })
    .from(s.products)
    .leftJoin(priced, eq(priced.productId, s.products.id))
    .where(productInDoubt)
    .orderBy(desc(stores), asc(s.products.name), asc(s.products.id))
    .limit(limit);
  const matcher = await loadProductMatcher(db);
  return {
    total: total.n,
    items: rows.map((r) => ({
      id: r.id,
      name: r.name,
      brand: r.brand,
      packageLabel: r.packageLabel,
      stores: r.stores,
      proposals: matcher.proposals(matcher.match(productInputOf(r))),
    })),
  };
}

// ---------------------------------------------------------------------------
// The links made from the name, for a person to undo

export interface ProductLinkedByName {
  id: string;
  name: string;
  brand: string | null;
  packageLabel: string;
  stores: number;
  ingredient: { id: string; name: string };
}

const escapeLike = (q: string) => `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;

/** Every word of `q` is in the product's name, its brand or its food. Those in more stores first. */
export async function loadProductsLinkedByName(db: Database, { q, limit }: { q?: string; limit: number }): Promise<{ total: number; items: ProductLinkedByName[] }> {
  const linkedByName = and(eq(s.products.scope, "public"), sql`${markBy} = 'auto'`, sql`${markOutcome} = 'linked'`)!;
  const eff = effectiveIngredients(null);
  const words = (q ?? "").split(/\s+/).filter(Boolean).map(escapeLike);
  const found = and(linkedByName, ...words.map((w) => or(ilike(s.products.name, w), ilike(s.products.brand, w), ilike(eff.canonicalName, w))))!;
  const itsLink = and(eq(s.productMatches.productId, s.products.id), eq(s.productMatches.status, "approved"), isNull(s.productMatches.ownerPrincipalId));
  const [total] = await db
    .select({ n: count() })
    .from(s.products)
    .innerJoin(s.productMatches, itsLink)
    .innerJoin(eff, eq(eff.sourceId, s.productMatches.ingredientId))
    .where(found);
  if (!total?.n) return { total: 0, items: [] };
  const { priced, stores } = storesOf(db, linkedByName);
  const rows = await db
    .select({
      id: s.products.id,
      name: s.products.name,
      brand: s.products.brand,
      packageLabel: s.products.packageLabel,
      stores,
      ingredientId: eff.id,
      ingredientName: eff.canonicalName,
    })
    .from(s.products)
    .innerJoin(s.productMatches, itsLink)
    .innerJoin(eff, eq(eff.sourceId, s.productMatches.ingredientId))
    .leftJoin(priced, eq(priced.productId, s.products.id))
    .where(found)
    .orderBy(desc(stores), asc(s.products.name), asc(s.products.id))
    .limit(limit);
  return { total: total.n, items: rows.map(({ ingredientId, ingredientName, ...r }) => ({ ...r, ingredient: { id: ingredientId, name: ingredientName } })) };
}
