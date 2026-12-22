import { schema as s } from "@boh/db";
import { type SQL, sql } from "drizzle-orm";

/**
 * The failures answered by a later import of the same page, which says how it is going: they leave
 * the lists, the report and its counts, and are not tried again. Same page: the same link, or the
 * address the page gave for itself. The lines that repeated the failed one in its paste go with it
 * (docs/algoritmi/import.md §4.2).
 *
 * Their ids, of one account or (the nightly cleanup) of all. It depends on no row outside, so
 * Postgres works it out once: «Da controllare» asks for it every two seconds. A window and not a
 * join of the failures with the later items, which the planner turns into all against all.
 */
export function supersededItems(principalId?: string): SQL {
  return sql`(
    with address as (
      select i.id, i.status, i.created_at, max(i.created_at) over (partition by i.owner_principal_id, v.url) as latest
      from ${s.importItems} i
      left join ${s.recipeDrafts} d on d.id = i.draft_id
      left join ${s.recipes} r on r.id = i.recipe_id
      cross join lateral (values (i.input_url), (d.canonical_url), (r.canonical_url)) as v(url)
      where v.url is not null and ${principalId ? sql`i.owner_principal_id = ${principalId}` : sql`true`}
    ), answered as (
      select distinct id from address where status = 'failed' and latest > created_at
    )
    select id from answered
    union all
    select again.id
    from answered
    join ${s.importItems} first on first.id = answered.id
    join ${s.importItems} again on again.batch_id = first.batch_id and again.input_url = first.input_url
    where again.error_code = 'DUPLICATE_IN_BATCH'
  )`;
}
