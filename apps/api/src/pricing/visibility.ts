import { attributionFor, type ContextCoverage, type PriceObservation, type Product, type ProductWithPrice, type Promotion, SALES_CONTEXTS_MAX, type SalesContext } from "@boh/contracts";
import { effectiveIngredients, loadEffectiveIngredients, schema as s, type Database, type Tx } from "@boh/db";
import { DEFAULT_TIME_ZONE } from "@boh/domain";
import { and, eq, inArray, isNotNull, isNull, or, sql, type Column, type SQL } from "drizzle-orm";
import type { Config } from "../config.ts";
import type { SessionPrincipal } from "../http/env.ts";
import { ACCOUNT_KINDS, accountRequired, hasAccount } from "../security/session.ts";

/** Trim the decimal tail Postgres numeric(20,6) adds: "4.000000" → "4". */
export function dec(v: string): string;
export function dec(v: string | null): string | null;
export function dec(v: string | null): string | null {
  if (v === null) return null;
  return v.includes(".") ? v.replace(/0+$/, "").replace(/\.$/, "") : v;
}

type Db = Database | Tx;

/**
 * Source states whose stores and prices may be read (docs/algoritmi/spesa.md §10).
 * `degraded` only stops the refresh: what the source already wrote passed its
 * gate and ages out with its freshness. `evaluating` and `disabled` never show.
 */
export const READABLE_PROVIDER_STATUSES = ["enabled", "degraded"] as const;

export function providerReadable(status: string): boolean {
  return (READABLE_PROVIDER_STATUSES as readonly string[]).includes(status);
}

const quoted = (values: readonly string[]) => sql.raw(values.map((x) => `'${x}'`).join(", "));

/** The source is read from a chain's own site: its policy keeps it to people with an account (docs/decisions.md). */
const accountOnly = (policy: SQL) => sql`coalesce(${policy} ->> 'accountOnly', 'false') = 'true'`;

/**
 * The row's source may be read by this principal; a row without a source has none to check.
 * An `accountOnly` source is for accounts: a guest has a principal too, so its kind decides.
 * `shared`: the answer is read by others as well, some without an account (a room), and then
 * such a source is never used, whoever asks.
 */
function providerActive(providerId: Column, principalId: string | null, shared: boolean): SQL {
  const mayRead =
    principalId && !shared
      ? sql`(not ${accountOnly(sql`pp.policy`)} or exists (select 1 from ${s.principals} reader where reader.id = ${principalId} and reader.kind in (${quoted(ACCOUNT_KINDS)})))`
      : sql`not ${accountOnly(sql`pp.policy`)}`;
  return sql`(${providerId} is null or exists (select 1 from ${s.priceProviders} pp where pp.id = ${providerId} and pp.status in (${quoted(READABLE_PROVIDER_STATUSES)}) and ${mayRead}))`;
}

/**
 * A context is visible when its source is active (spesa.md §10) and it is public
 * (and not demo outside DEMO_MODE) or private and owned by the caller (spec §11.6,
 * AC-27, AC-53). A chain's price list is never one of them: nobody shops in it, the
 * stores of the chain read it (`pricesOf`).
 */
export function contextVisible(config: Pick<Config, "DEMO_MODE">, principalId: string | null, shared = false): SQL {
  const scope = principalId
    ? or(eq(s.salesContexts.scope, "public"), eq(s.salesContexts.ownerPrincipalId, principalId))!
    : eq(s.salesContexts.scope, "public");
  const visible = and(scope, isNull(s.salesContexts.retailerId), providerActive(s.salesContexts.providerId, principalId, shared))!;
  return config.DEMO_MODE ? visible : and(visible, sql`${s.salesContexts.dataMode} <> 'demo'`)!;
}

/**
 * Whose prices each of these stores has: its own, and the list of its chain when a person added the
 * store (docs/algoritmi/spesa.md §6.1). Public stores come from a source that already has their
 * prices, the chain's list would only repeat them. One rule for the costs, the lists and the counts.
 */
export const priceSources = (contexts: SQL): SQL => sql`(
  select c.id as context_id, c.id as source_id from sales_contexts c where c.id in (${contexts})
  union all
  select c.id, list.id from sales_contexts c
  inner join stores st on st.id = c.store_id
  inner join sales_contexts list on list.retailer_id = st.retailer_id
  where c.id in (${contexts}) and c.scope = 'private' and c.data_mode <> 'demo')`;

/** The price counts in this store. `observationVisible` still decides who may read it. */
export const pricesOf = (contextId: string): SQL => sql`${s.priceObservations.contextId} in (select source_id from ${priceSources(sql`${contextId}::uuid`)} sources)`;

/**
 * Observations the caller may use: public ones and their own manual prices, from
 * an active source (spesa.md §10: a source under evaluation never shows).
 */
export function observationVisible(principalId: string | null, shared = false): SQL {
  const owner = principalId
    ? or(isNull(s.priceObservations.ownerPrincipalId), eq(s.priceObservations.ownerPrincipalId, principalId))!
    : isNull(s.priceObservations.ownerPrincipalId);
  return and(owner, providerActive(s.priceObservations.providerId, principalId, shared))!;
}

/**
 * What a stored price is, as its adapter wrote it in `provenance.priceRole`
 * (docs/algoritmi/spesa.md A.5): a full price, or only an offer (a flyer) that is
 * never a base price. Without the key it is a full price. A price taken out of use has the role
 * "withdrawn" (`withdrawPrices`), which is neither: no reader asks for it.
 */
export type PriceRole = "full" | "offer_only";

export function priceRoleIs(role: PriceRole): SQL {
  const value = sql`${s.priceObservations.provenance} ->> 'priceRole'`;
  return role === "full" ? sql`(${value} is null or ${value} = 'full')` : sql`${value} = 'offer_only'`;
}

/**
 * A price somebody can pay: a full one, or an offer that says how much and until when. With `at`,
 * an offer already over is left out too: for the lists; a cost asks on the day of the shopping.
 */
export function pricePayable(at?: Date): SQL {
  const promo = (key: string) => sql`${s.priceObservations.promotion} ->> ${sql.raw(`'${key}'`)}`;
  const running = at ? sql`and (${promo("validUntil")})::timestamptz >= ${at.toISOString()}::timestamptz` : sql``;
  return sql`(${priceRoleIs("full")} or (${priceRoleIs("offer_only")} and ${promo("priceCents")} is not null and ${promo("validUntil")} is not null ${running}))`;
}

/**
 * Public products from an active source (demo ones only for demo contexts) and the caller's
 * private ones. Like stores and prices (spesa.md §10), a public product of a source that is
 * evaluating or disabled never shows: not in a search, not as a quote candidate.
 */
export function productVisible(principalId: string | null, demoContext: boolean, shared = false): SQL {
  const active = providerActive(s.products.providerId, principalId, shared);
  const pub = demoContext
    ? and(eq(s.products.scope, "public"), active)!
    : and(
        eq(s.products.scope, "public"),
        active,
        sql`not exists (select 1 from ${s.priceProviders} pp where pp.id = ${s.products.providerId} and pp.is_demo)`,
      )!;
  return principalId ? or(pub, eq(s.products.ownerPrincipalId, principalId))! : pub;
}

export function matchVisible(principalId: string | null): SQL {
  return principalId
    ? or(isNull(s.productMatches.ownerPrincipalId), eq(s.productMatches.ownerPrincipalId, principalId))!
    : isNull(s.productMatches.ownerPrincipalId);
}

/**
 * The match makes its product a food for the caller: approved, public or their own, to an ingredient
 * they can see. `eff` is joined here. The one rule for a store's page and its count
 * (docs/decisions.md, «La pagina di un negozio»); the operator's pages, where matches are made, don't use it.
 */
export function foodMatch(eff: ReturnType<typeof effectiveIngredients>, principalId: string | null): SQL {
  return and(eq(eff.sourceId, s.productMatches.ingredientId), eq(s.productMatches.status, "approved"), matchVisible(principalId))!;
}

export function productIsFood(principalId: string | null): SQL {
  const eff = effectiveIngredients(principalId, "food_eff");
  return sql`${s.products.id} in (select ${s.productMatches.productId} from ${s.productMatches} inner join ${eff} on ${foodMatch(eff, principalId)})`;
}

export type ContextRow = {
  ctx: typeof s.salesContexts.$inferSelect;
  store: typeof s.stores.$inferSelect | null;
  retailer: typeof s.retailers.$inferSelect | null;
  /** Only people with an account may see it, so never in a room. */
  accountOnly: boolean;
};

export function toSalesContext({ ctx, store, retailer, accountOnly }: ContextRow, coverage?: ContextCoverage): SalesContext {
  return {
    id: ctx.id,
    providerId: ctx.providerId,
    storeId: ctx.storeId,
    retailerId: retailer?.id ?? null,
    retailerName: retailer?.name ?? null,
    storeName: store?.name ?? null,
    address: store?.address ?? null,
    city: store?.city ?? null,
    postalCode: store?.postalCode ?? null,
    area: ctx.area,
    channel: ctx.channel,
    fulfillment: ctx.fulfillment,
    currency: "EUR",
    scope: ctx.scope,
    dataMode: ctx.dataMode,
    osmId: store?.osmId ?? null,
    ...(accountOnly ? { accountOnly } : {}),
    ...(coverage ? { coverage } : {}),
  };
}

export async function loadContexts(db: Db, where: SQL, limit = SALES_CONTEXTS_MAX): Promise<ContextRow[]> {
  return db
    .select({
      ctx: s.salesContexts,
      store: s.stores,
      retailer: s.retailers,
      accountOnly: sql<boolean>`exists (select 1 from ${s.priceProviders} pp where pp.id = ${s.salesContexts.providerId} and ${accountOnly(sql`pp.policy`)})`,
    })
    .from(s.salesContexts)
    .leftJoin(s.stores, eq(s.stores.id, s.salesContexts.storeId))
    .leftJoin(s.retailers, eq(s.retailers.id, s.stores.retailerId))
    .where(where)
    .orderBy(sql`${s.salesContexts.scope} desc`, s.stores.name, s.salesContexts.id)
    .limit(limit);
}

export async function loadVisibleContext(db: Db, config: Pick<Config, "DEMO_MODE">, id: string, principalId: string | null, shared = false): Promise<ContextRow | null> {
  const [row] = await loadContexts(db, and(eq(s.salesContexts.id, id), contextVisible(config, principalId, shared))!, 1);
  return row ?? null;
}

/**
 * A sales context for this session's search, quote or room: public ones for
 * everybody, private ones only for their owner's account. A guest pointing at
 * their own private store from before accounts were required is told to sign
 * in; anything else not visible is null (the caller answers 404).
 */
export async function loadContextForSession(
  db: Db,
  config: Pick<Config, "DEMO_MODE">,
  id: string,
  session: SessionPrincipal | null,
): Promise<ContextRow | null> {
  const viewer = hasAccount(session) ? session.principalId : null;
  const row = await loadVisibleContext(db, config, id, viewer);
  if (row || !session || viewer) return row;
  if (await loadVisibleContext(db, config, id, session.principalId)) throw accountRequired(session);
  return null;
}

/** How many foods have a usable price for the caller in each context, and the latest date: what the store's page lists. */
export async function contextCoverage(db: Db, contextIds: string[], principalId: string | null, now = new Date()): Promise<Map<string, ContextCoverage>> {
  const out = new Map<string, ContextCoverage>();
  for (const id of contextIds) out.set(id, { pricedProducts: 0, lastObservedAt: null });
  if (contextIds.length === 0) return out;
  const sources = priceSources(sql.join(contextIds.map((id) => sql`${id}::uuid`), sql`, `));
  const rows = await db
    .select({
      contextId: s.salesContexts.id,
      n: sql<number>`count(distinct ${s.priceObservations.productId})::int`,
      last: sql<Date | null>`max(${s.priceObservations.observedAt})`,
    })
    .from(s.priceObservations)
    .innerJoin(sql`${sources} sources`, sql`sources.source_id = ${s.priceObservations.contextId}`)
    .innerJoin(s.salesContexts, sql`${s.salesContexts.id} = sources.context_id`)
    .innerJoin(s.products, eq(s.products.id, s.priceObservations.productId))
    .where(
      and(
        observationVisible(principalId),
        pricePayable(now),
        // Demo products count only in demo stores.
        or(productVisible(principalId, false), and(eq(s.salesContexts.dataMode, "demo"), productVisible(principalId, true))),
        productIsFood(principalId),
      ),
    )
    .groupBy(s.salesContexts.id);
  for (const r of rows) {
    out.set(r.contextId, { pricedProducts: r.n, lastObservedAt: r.last ? new Date(r.last).toISOString() : null });
  }
  return out;
}

type ObservationRow = typeof s.priceObservations.$inferSelect;
type ProductRow = typeof s.products.$inferSelect;

/** Registry key of every price provider, by id (a handful of rows). */
export async function providerKeys(db: Db): Promise<Map<string, string>> {
  const rows = await db.select({ id: s.priceProviders.id, key: s.priceProviders.key }).from(s.priceProviders);
  return new Map(rows.map((r) => [r.id, r.key]));
}

export const isOfferOnly = (o: Pick<ObservationRow, "provenance">): boolean => (o.provenance as { priceRole?: string } | null)?.priceRole === "offer_only";

export function toObservation(o: ObservationRow, keys?: Map<string, string>): PriceObservation {
  return {
    id: o.id,
    productId: o.productId,
    contextId: o.contextId,
    price: { amountCents: o.priceCents, currency: "EUR" },
    unitPriceCentsPerBase: null,
    usableQuantity: { value: dec(o.usableQuantity), unit: o.usableUnit },
    observedAt: o.observedAt.toISOString(),
    observedAtPrecision: o.observedAtPrecision,
    fetchedAt: o.fetchedAt.toISOString(),
    validFrom: o.validFrom?.toISOString() ?? null,
    validUntil: o.validUntil?.toISOString() ?? null,
    sourceType: o.sourceType,
    sourceUrl: o.sourceUrl,
    providerId: o.providerId,
    promotion: (o.promotion as Promotion | null) ?? null,
    ...(isOfferOnly(o) ? { offerOnly: true as const } : {}),
    availability: o.availability,
    // Only provider prices carry a credit line; manual and demo never do.
    attribution: o.sourceType === "provider" && o.providerId ? attributionFor(keys?.get(o.providerId)) : null,
  };
}

export function toProduct(p: ProductRow, ingredientIds: string[]): Product {
  return {
    id: p.id,
    name: p.name,
    brand: p.brand,
    packageLabel: p.packageLabel,
    net: p.netQuantity && p.netUnit ? { value: dec(p.netQuantity), unit: p.netUnit } : null,
    drained: p.drainedQuantity && p.drainedUnit ? { value: dec(p.drainedQuantity), unit: p.drainedUnit } : null,
    usable: { value: dec(p.usableQuantity), unit: p.usableUnit },
    multipackCount: p.multipackCount,
    variableWeight: p.variableWeight,
    scope: p.scope,
    ingredientIds,
  };
}

/**
 * Latest visible observation per product in one store (DISTINCT ON), its chain's list
 * included. By default the prices somebody can pay (`pricePayable`), without the offers
 * already over when `at` is given; or those of one role (spesa.md A.5). On the same day the caller's own price wins: it has no time,
 * so it is dated at midnight and any catalogue price of that day would hide it.
 */
export async function latestObservations(
  db: Db,
  contextId: string,
  productIds: string[],
  principalId: string | null,
  { role, at, shared = false }: { role?: PriceRole; at?: Date; shared?: boolean } = {},
): Promise<Map<string, ObservationRow>> {
  const out = new Map<string, ObservationRow>();
  if (productIds.length === 0) return out;
  const rows = await db
    .selectDistinctOn([s.priceObservations.productId])
    .from(s.priceObservations)
    .where(
      and(
        pricesOf(contextId),
        inArray(s.priceObservations.productId, productIds),
        observationVisible(principalId, shared),
        role ? priceRoleIs(role) : pricePayable(at),
      ),
    )
    .orderBy(
      s.priceObservations.productId,
      sql`(${s.priceObservations.observedAt} at time zone ${sql.raw(`'${DEFAULT_TIME_ZONE}'`)})::date desc`,
      sql`(${s.priceObservations.ownerPrincipalId} is not null) desc`,
      sql`${s.priceObservations.observedAt} desc`,
      sql`${s.priceObservations.createdAt} desc`,
    );
  for (const r of rows) out.set(r.productId, r);
  return out;
}

/**
 * Which of these products the price list of the store's chain never had, not even at a price since
 * withdrawn (docs/algoritmi/spesa.md §5.7). A store without such a list answers none: a few prices
 * typed by a person or read from a crowd say nothing of what else is on its shelves.
 */
export async function neverStocked(db: Db, contextId: string, productIds: string[], principalId: string | null, shared = false): Promise<string[]> {
  if (productIds.length === 0) return [];
  const visible = and(pricesOf(contextId), observationVisible(principalId, shared))!;
  const list = await db
    .select({ id: s.priceObservations.id })
    .from(s.priceObservations)
    .innerJoin(s.salesContexts, eq(s.salesContexts.id, s.priceObservations.contextId))
    .where(and(visible, isNotNull(s.salesContexts.retailerId)))
    .limit(1);
  if (list.length === 0) return [];
  const had = new Set((await db.selectDistinct({ id: s.priceObservations.productId }).from(s.priceObservations).where(and(visible, inArray(s.priceObservations.productId, productIds)))).map((r) => r.id));
  return productIds.filter((id) => !had.has(id));
}

/**
 * Visible ingredient mappings of the given products, as the ingredients they read as: a merged
 * one as its target, someone else's private one not at all (alimenti.md §3.4, §3.6).
 */
export async function productIngredients(db: Db, productIds: string[], principalId: string | null): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (productIds.length === 0) return out;
  const rows = await db
    .select({ productId: s.productMatches.productId, ingredientId: s.productMatches.ingredientId })
    .from(s.productMatches)
    .where(and(inArray(s.productMatches.productId, productIds), eq(s.productMatches.status, "approved"), matchVisible(principalId)));
  const eff = await loadEffectiveIngredients(db, rows.map((r) => r.ingredientId), principalId);
  for (const r of rows) {
    const id = eff.get(r.ingredientId)?.id;
    const list = out.get(r.productId) ?? [];
    if (id && !list.includes(id)) out.set(r.productId, [...list, id].sort());
  }
  return out;
}

export async function withPrices(db: Db, products: ProductRow[], contextId: string, principalId: string | null, now = new Date()): Promise<ProductWithPrice[]> {
  const ids = products.map((p) => p.id);
  const [ings, obs, keys] = await Promise.all([productIngredients(db, ids, principalId), latestObservations(db, contextId, ids, principalId, { at: now }), providerKeys(db)]);
  return products.map((p) => {
    const o = obs.get(p.id);
    return { ...toProduct(p, ings.get(p.id) ?? []), observation: o ? toObservation(o, keys) : null };
  });
}
