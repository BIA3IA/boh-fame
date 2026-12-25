import type { FoodUsage } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { sql } from "drizzle-orm";
import { listVisible, pantryVisible } from "../houses/access.ts";

export const noUsage = (): FoodUsage => ({ recipes: 0, lots: 0, staples: 0, lists: 0, houseLists: 0, rooms: 0, inHousePantry: false });

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/**
 * Where each private food of a person is used, by the food it reads as. Only in what they see: their
 * recipes, the pantries and the lists that are theirs or of a house they are in now, the rooms they are
 * in. A row left in a house they went away from is not counted, though a merge moves it too.
 */
export async function foodUsage(db: Database | Tx, principalId: string): Promise<Map<string, FoodUsage>> {
  const rows = await db.execute<{ id: string } & FoodUsage>(sql`
    with mine as (
      select i.id, coalesce(i.merged_into_id, i.id) as food from ingredients i
      join ingredients t on t.id = coalesce(i.merged_into_id, i.id)
      where i.owner_principal_id = ${principalId}::uuid and t.owner_principal_id = ${principalId}::uuid
    ), used as (
      select m.food, 'recipe' as what, r.id, false as house from recipes r
        join recipe_ingredients l on l.recipe_version_id = r.current_version_id join mine m on m.id = l.ingredient_id
        where r.owner_principal_id = ${principalId}::uuid and r.status <> 'archived'
      union all
      select m.food, 'lot', x.id, ${s.pantries.houseId} is not null from pantry_lots x
        join ${s.pantries} on ${s.pantries.id} = x.pantry_id join mine m on m.id = x.ingredient_id where ${pantryVisible(principalId)}
      union all
      select m.food, 'staple', x.pantry_id, ${s.pantries.houseId} is not null from pantry_staples x
        join ${s.pantries} on ${s.pantries.id} = x.pantry_id join mine m on m.id = x.ingredient_id where ${pantryVisible(principalId)}
      union all
      select m.food, 'list', ${s.shoppingLists.id}, ${s.shoppingLists.houseId} is not null from ${s.shoppingLists}
        join shopping_items x on x.list_id = ${s.shoppingLists.id}
        cross join lateral regexp_matches(coalesce(x.content->>'ingredientId', '') || ' ' || coalesce(x.content->>'requirementIds', ''), ${UUID}, 'g') as named(id)
        join mine m on m.id::text = named.id[1]
        where ${s.shoppingLists.status} = 'active' and ${listVisible(principalId)}
      union all
      select m.food, 'room', o.id, false from room_shared_items x
        join room_members b on b.id = x.member_id and b.principal_id = ${principalId}::uuid and b.state = 'active'
        join rooms o on o.id = x.room_id and o.state <> 'closed' join mine m on m.id = x.ingredient_id
    )
    select food as id,
      count(distinct id) filter (where what = 'recipe')::int as recipes,
      count(distinct id) filter (where what = 'lot')::int as lots,
      count(distinct id) filter (where what = 'staple')::int as staples,
      count(distinct id) filter (where what = 'list')::int as lists,
      count(distinct id) filter (where what = 'list' and house)::int as "houseLists",
      count(distinct id) filter (where what = 'room')::int as rooms,
      coalesce(bool_or(house) filter (where what in ('lot', 'staple')), false) as "inHousePantry"
    from used group by food`);
  return new Map([...rows].map(({ id, ...usage }) => [id, usage]));
}
