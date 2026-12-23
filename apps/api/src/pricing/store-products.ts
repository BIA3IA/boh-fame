import { DEPARTMENT_ORDER, type Department, type StoreDepartments } from "@boh/contracts";
import { effectiveIngredients, schema as s, type Database } from "@boh/db";
import { normalizeIngredientName } from "@boh/domain";
import { and, eq, getTableColumns, ilike, or, sql, type SQL } from "drizzle-orm";
import { matchVisible, observationVisible, priceRoleIs, productVisible } from "./visibility.ts";

/** What the page of one store shows to one person. */
export interface StoreView {
  contextId: string;
  demo: boolean;
  principalId: string | null;
}

const ORDER = sql.raw(`array[${DEPARTMENT_ORDER.map((d) => `'${d}'`).join(", ")}]`);
const likeEscape = (q: string) => q.replace(/[%_\\]/g, (m) => `\\${m}`);

/**
 * The foods priced in the store, one row per product. A product linked to foods of two departments is
 * in the first of the list's order, so nothing is counted twice; without a department it is in «altro».
 */
function storeFoods(db: Database, { contextId, demo, principalId }: StoreView) {
  const eff = effectiveIngredients(principalId, "store_eff");
  const food = db
    .select({
      productId: s.productMatches.productId,
      position: sql<number>`min(array_position(${ORDER}, coalesce(${eff.department}::text, 'altro')))`.as("position"),
      foodIds: sql<string[]>`array_agg(${eff.id})`.as("food_ids"),
    })
    .from(s.productMatches)
    .innerJoin(eff, eq(eff.sourceId, s.productMatches.ingredientId))
    .where(and(eq(s.productMatches.status, "approved"), matchVisible(principalId)))
    .groupBy(s.productMatches.productId)
    .as("food");
  const priced = db
    .selectDistinct({ productId: s.priceObservations.productId })
    .from(s.priceObservations)
    .where(and(eq(s.priceObservations.contextId, contextId), observationVisible(principalId), priceRoleIs("full")))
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

/**
 * The foods a search names, with everything under them: «pasta» gives spaghetti, whose family is
 * pasta. The names are read as the ingredient picker does (`suggestIngredients`): from the start of
 * a word, public synonyms included, a private name only for its owner. In a synonym what follows «a»
 * describes the food and doesn't name it: «patate a pasta gialla» are not pasta.
 */
async function foodsNamed(db: Database, q: string, principalId: string | null): Promise<string[]> {
  const key = normalizeIngredientName(q);
  if (key.length < 2) return [];
  const prefix = `${likeEscape(key)}%`;
  const word = `% ${prefix}`;
  const described = `% a ${prefix}`;
  const eff = effectiveIngredients(principalId, "named_eff");
  const rows = await db.execute<{ id: string }>(sql`
    with recursive named(id) as (
      select ${eff.id} from ${eff}
      where (${eff.sourceOwnerId} is null or ${eff.sourceOwnerId} = ${principalId})
        and (lower(${eff.sourceName}) like ${prefix} or lower(${eff.sourceName}) like ${word}
          or exists (
            select 1 from ${s.ingredientAliases} a
            where a.ingredient_id = ${eff.sourceId} and a.status = 'approved' and a.owner_principal_id is null
              and (a.alias_normalized like ${prefix} or (a.alias_normalized like ${word} and a.alias_normalized not like ${described}))))
      union
      select child.id from ${s.ingredients} child inner join named on child.parent_id = named.id
    )
    select id from named`);
  return rows.map((r) => r.id);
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
  if (q) {
    const like = `%${likeEscape(q)}%`;
    const named = await foodsNamed(db, q, view.principalId);
    filters.push(
      or(
        ilike(s.products.name, like),
        ilike(s.products.brand, like),
        named.length ? sql`${food.foodIds} && array[${sql.join(named.map((id) => sql`${id}`), sql`, `)}]::uuid[]` : undefined,
      )!,
    );
  }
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
