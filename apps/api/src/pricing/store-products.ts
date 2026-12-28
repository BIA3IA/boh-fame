import { DEPARTMENT_ORDER, type Department, STORE_SUGGESTIONS, type StoreDepartments } from "@boh/contracts";
import { effectiveIngredients, schema as s, type Database } from "@boh/db";
import { and, type Column, eq, getTableColumns, or, sql, type SQL } from "drizzle-orm";
import { foodMatch, observationVisible, pricePayable, pricesOf, productVisible } from "./visibility.ts";

/** What the page of one store shows to one person. */
export interface StoreView {
  contextId: string;
  demo: boolean;
  principalId: string | null;
  /** An offer already over is not a price; missing: now. */
  now?: Date;
}

const ORDER = sql.raw(`array[${DEPARTMENT_ORDER.map((d) => `'${d}'`).join(", ")}]`);

/**
 * The foods priced in the store, one row per product. A product linked to foods of two departments is
 * in the first of the list's order, so nothing is counted twice; without a department it is in «altro».
 */
function storeFoods(db: Database, { contextId, demo, principalId, now = new Date() }: StoreView) {
  const eff = effectiveIngredients(principalId, "store_eff");
  const food = db
    .select({
      productId: s.productMatches.productId,
      position: sql<number>`min(array_position(${ORDER}, coalesce(${eff.department}::text, 'altro')))`.as("position"),
      foodIds: sql<string[]>`array_agg(${eff.id})`.as("food_ids"),
    })
    .from(s.productMatches)
    .innerJoin(eff, foodMatch(eff, principalId))
    .groupBy(s.productMatches.productId)
    .as("food");
  const priced = db
    .selectDistinct({ productId: s.priceObservations.productId })
    .from(s.priceObservations)
    .where(and(pricesOf(contextId), observationVisible(principalId), pricePayable(now)))
    .as("priced");
  return { food, priced, visible: productVisible(principalId, demo) };
}

/** Counts per department, in one grouped query. */
export async function storeDepartments(db: Database, view: StoreView): Promise<StoreDepartments> {
  const { food, priced, visible } = storeFoods(db, view);
  const rows = await db
    .select({ position: food.position, count: sql<number>`count(*)::int` })
    .from(s.products)
    .innerJoin(priced, eq(priced.productId, s.products.id))
    .innerJoin(food, eq(food.productId, s.products.id))
    .where(visible)
    .groupBy(food.position)
    .orderBy(food.position);
  return {
    departments: rows.map((r) => ({ department: DEPARTMENT_ORDER[r.position - 1]!, count: r.count })),
    total: rows.reduce((sum, r) => sum + r.count, 0),
  };
}

/** Without accents, apostrophes and punctuation, so «caffe» meets «Caffè» and «CAFFE' MACINATO». `foldedSql` does the same in the database, which has no unaccent. */
const folded = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** With a space before every word, the first too: «% pasta%» is a word that starts with «pasta». */
const foldedSql = (text: SQL | Column): SQL =>
  sql`(' ' || btrim(regexp_replace(lower(regexp_replace(normalize(${text}, NFD), '[\\u0300-\\u036f]', '', 'g')), '[^a-z0-9]+', ' ', 'g')))`;

/**
 * What follows «a» or «con» describes a food and doesn't name it: «patate a pasta gialla» are not
 * pasta, «cioccolato al latte» is not milk. «Di» is on purpose not among them, or «trancio di tonno»
 * would not be tuna: it describes only after a food made from another («farina di riso»).
 */
const DESCRIBES = " (a|ad|al|allo|alla|alle|ai|agli|all|con) .*$";
const MADE_FROM =
  "( (?:aceto|amido|bevanda|brodo|burro|confettura|crema|dad[io]|farin[ae]|fecola|fumetto|gelato|glassa|gnocchi|hummus|latte|lievito|marmellata|olio|pasta|pesto|salsa|sciroppo|semi|succo|tortellini|zucchero)(?: (?!di |d |de[il] |dell)[a-z0-9]+){0,2}) (?:di|d|dei|del|dell|della|dello|delle|degli) .*$";
const namingPart = (text: SQL): SQL => sql`regexp_replace(regexp_replace(${text}, ${DESCRIBES}, ''), ${MADE_FROM}, '\\1')`;

/** Words that say nothing on their own, unless they are all there is. */
const SMALL_WORDS = new Set("a ad ai al all alla alle allo agli con d da dei del dell della delle dello degli di e gli i il in l la le lo per un una uno".split(" "));

interface FoodsOfWord {
  /** The word is anywhere in the food's names. */
  mentioned: string[];
  /** The word is in the part that names the food. */
  named: string[];
}

/**
 * For each word, the foods it finds, with everything under them: «pasta» gives spaghetti, whose
 * family is pasta. It reads the names and the public synonyms from the start of a word; a private
 * name is only for its owner.
 */
async function foodsOfWords(db: Database, words: string[], principalId: string | null): Promise<FoodsOfWord[]> {
  const eff = effectiveIngredients(principalId, "named_eff");
  const rows = await db.execute<{ n: number; id: string; named: boolean }>(sql`
    with recursive words(n, pattern) as (values ${sql.join(words.map((w, n) => sql`(${n}::int, ${`% ${w}%`}::text)`), sql`, `)}),
    texts as materialized (
      select ${eff.id} as id, ${foldedSql(sql`${eff.sourceName}`)} as text from ${eff}
      where ${eff.sourceOwnerId} is null or ${eff.sourceOwnerId} = ${principalId}
      union all
      select ${eff.id}, ${foldedSql(sql`a.alias_normalized`)} from ${eff}
      inner join ${s.ingredientAliases} a on a.ingredient_id = ${eff.sourceId} and a.status = 'approved' and a.owner_principal_id is null
      where ${eff.sourceOwnerId} is null or ${eff.sourceOwnerId} = ${principalId}
    ),
    found(n, id, named) as (
      select words.n, texts.id, ${namingPart(sql`texts.text`)} like words.pattern from texts inner join words on texts.text like words.pattern
      union
      select found.n, child.id, found.named from ${s.ingredients} child inner join found on child.parent_id = found.id
    )
    select n, id, bool_or(named) as named from found group by n, id`);
  return words.map((_, n) => {
    const mine = rows.filter((r) => r.n === n);
    return { mentioned: mine.map((r) => r.id), named: mine.filter((r) => r.named).map((r) => r.id) };
  });
}

/**
 * What a search finds: every word is in the name, the brand or the food of the product, and at least
 * one names it (`DESCRIBES`). Several words written as the product has them are enough: who types
 * «patate a pasta gialla» wants those.
 */
async function searchFilter(db: Database, q: string, principalId: string | null, foodIds: SQL): Promise<SQL> {
  const phrase = folded(q);
  if (!phrase) return sql`false`;
  const all = [...new Set(phrase.split(" "))];
  const telling = all.filter((w) => !SMALL_WORDS.has(w));
  const words = telling.length ? telling : all;
  const foods = await foodsOfWords(db, words, principalId);
  const name = foldedSql(s.products.name);
  const brand = foldedSql(sql`coalesce(${s.products.brand}, '')`);
  const among = (ids: string[]) => (ids.length ? sql`${foodIds} && ${sql.param(`{${ids.join(",")}}`)}::uuid[]` : undefined);
  const each = words.map((w, i) => {
    const like = `% ${w}%`;
    return {
      mentions: or(sql`${name} like ${like}`, sql`${brand} like ${like}`, among(foods[i]!.mentioned))!,
      names: or(sql`${namingPart(name)} like ${like}`, sql`${brand} like ${like}`, among(foods[i]!.named))!,
    };
  });
  const byWords = and(...each.map((e) => e.mentions), or(...each.map((e) => e.names)))!;
  return all.length > 1 ? or(byWords, sql`${name} like ${`% ${phrase}%`}`)! : byWords;
}

/** Where a page ends: the sort key of its last product. */
export type ProductCursor = [name: string, usableQuantity: string, id: string];

/** One page of the store's foods and how many there are in all. The rows still need their prices (`withPrices`). */
export async function storeProducts(
  db: Database,
  view: StoreView,
  { department, q, after, limit }: { department?: Department; q?: string; after: ProductCursor | null; limit: number },
): Promise<{ rows: Array<typeof s.products.$inferSelect>; total: number; next: ProductCursor | null }> {
  const { food, priced, visible } = storeFoods(db, view);
  const filters: SQL[] = [visible];
  if (department) filters.push(eq(food.position, DEPARTMENT_ORDER.indexOf(department) + 1));
  if (q) filters.push(await searchFilter(db, q, view.principalId, sql`${food.foodIds}`));
  const beyond = after ? sql`(${s.products.name}, ${s.products.usableQuantity}, ${s.products.id}) > (${after[0]}, ${after[1]}::numeric, ${after[2]}::uuid)` : undefined;
  const [page, [count]] = await Promise.all([
    db
      .select(getTableColumns(s.products))
      .from(s.products)
      .innerJoin(priced, eq(priced.productId, s.products.id))
      .innerJoin(food, eq(food.productId, s.products.id))
      .where(and(...filters, beyond))
      .orderBy(s.products.name, s.products.usableQuantity, s.products.id)
      .limit(limit + 1),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(s.products)
      .innerJoin(priced, eq(priced.productId, s.products.id))
      .innerJoin(food, eq(food.productId, s.products.id))
      .where(and(...filters)),
  ]);
  const rows = page.slice(0, limit);
  const last = page.length > limit ? rows.at(-1)! : null;
  return { rows, total: count!.n, next: last ? [last.name, last.usableQuantity, last.id] : null };
}

/**
 * The products of the store closest to what is being written, food or not: first those whose name starts
 * with it, then those it names (`DESCRIBES`), then the shorter names, which say less besides.
 */
export async function storeSuggestions(db: Database, view: StoreView, q: string): Promise<Array<{ product: typeof s.products.$inferSelect; department: Department }>> {
  const phrase = folded(q);
  if (!phrase) return [];
  const { food, priced, visible } = storeFoods(db, view);
  const name = foldedSql(s.products.name);
  const rows = await db
    .select({ product: getTableColumns(s.products), position: food.position })
    .from(s.products)
    .innerJoin(priced, eq(priced.productId, s.products.id))
    .leftJoin(food, eq(food.productId, s.products.id))
    .where(and(visible, await searchFilter(db, q, view.principalId, sql`${food.foodIds}`)))
    .orderBy(
      sql`${name} like ${` ${phrase}%`} desc`,
      sql`${namingPart(name)} like ${`% ${phrase}%`} desc`,
      sql`length(${s.products.name})`,
      s.products.name,
      s.products.usableQuantity,
      s.products.id,
    )
    .limit(STORE_SUGGESTIONS);
  return rows.map((r) => ({ product: r.product, department: r.position === null ? "altro" : DEPARTMENT_ORDER[r.position - 1]! }));
}
