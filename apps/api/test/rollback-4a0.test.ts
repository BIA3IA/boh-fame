import { CalendarDays, MealCommentList, type CalendarSummary, type Meal } from "@boh/contracts";
import { addDays, zonedDate } from "@boh/domain";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runRetention } from "../src/jobs/retention.ts";
import { createTestContext, type Client } from "./harness.ts";

/**
 * Rollback compatibility proof for step 4a0 (docs/algoritmi/calendario-proposte.md §14, A.1, A.9):
 * runs today's 4a0 app against an isolated Postgres database that already has the synthetic DDL
 * of step 4a (`meal_kind = 'undecided'`, future `meal_comment_kind` values, extra `meals` columns,
 * `meal_option_rounds` and `meal_options` with `ON DELETE CASCADE`).
 *
 * Verifies:
 * - reading house and personal calendars, comments, and account exports never 500s;
 * - every mutation on an undecided meal (PATCH, COPY, SWAP either side, DELETE, RESTORE, table,
 *   guests) answers 409 `MEAL_UNDECIDED` and leaves the meal, its options and rounds intact;
 * - normal meals in the same slot can be created, edited, reordered, moved and deleted without
 *   touching the undecided meal or its options;
 * - creating an undecided meal is still refused (422) in 4a0.
 */

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let bianca: Client;
let giulia: Client;
let biancaPersonalCalId: string;
let houseCalId: string;
let houseId: string;
let biancaMemberId: string;
let giuliaMemberId: string;
let publicRecipeId: string;

let undecidedMealId: string;
let deletedUndecidedMealId: string;
let personalUndecidedMealId: string;
let normalSameSlotId: string;
let normalOtherDayId: string;
let undecidedGuestId: string;

const today = () => zonedDate(new Date());
const day = (n: number) => addDays(today(), n);

async function applySynthetic4aSchema() {
  // Enum extensions run as standalone statements before being referenced.
  await ctx.db.execute(sql.raw(`alter type meal_kind add value if not exists 'undecided'`));
  for (const kind of ["vote_opened", "meal_undecided", "option_added", "decided", "vote_unresolved", "decision_undone", "future_unknown_event"]) {
    await ctx.db.execute(sql.raw(`alter type meal_comment_kind add value if not exists '${kind}'`));
  }
  await ctx.db.execute(sql.raw(`create type meal_option_kind as enum ('recipe', 'free')`));
  await ctx.db.execute(sql.raw(`create type meal_option_status as enum ('open', 'chosen', 'discarded', 'withdrawn')`));
  await ctx.db.execute(sql.raw(`create type meal_decided_how as enum ('chosen', 'vote', 'wheel', 'deadline', 'deadline_wheel')`));

  await ctx.db.execute(
    sql.raw(`
      alter table meals
        add column vote_round smallint not null default 0,
        add column decided_at timestamptz,
        add column decided_by_principal_id uuid references principals(id) on delete set null,
        add column decided_how meal_decided_how,
        add column decided_version integer,
        add constraint meals_undecided_shape check (kind::text <> 'undecided' or (recipe_id is null and title = 'Da decidere' and decided_at is null)),
        add constraint meals_vote_round_range check (vote_round between 0 and 10)
    `),
  );

  await ctx.db.execute(
    sql.raw(`
      create table meal_option_rounds (
        meal_id uuid not null references meals(id) on delete cascade,
        round smallint not null,
        opened_at timestamptz not null default now(),
        opened_by_principal_id uuid references principals(id) on delete set null,
        decision_snapshot jsonb,
        primary key (meal_id, round)
      )
    `),
  );

  await ctx.db.execute(
    sql.raw(`
      create table meal_options (
        id uuid primary key default gen_random_uuid(),
        meal_id uuid not null references meals(id) on delete cascade,
        round smallint not null,
        position smallint not null,
        kind meal_option_kind not null,
        recipe_id uuid references recipes(id) on delete set null,
        title text not null,
        dedupe_key text not null,
        was_meal boolean not null default false,
        proposed_by_principal_id uuid references principals(id) on delete set null,
        status meal_option_status not null default 'open',
        keep_in_history boolean not null default false,
        closed_at timestamptz,
        created_at timestamptz not null default now(),
        foreign key (meal_id, round) references meal_option_rounds(meal_id, round) on delete cascade
      )
    `),
  );
}

beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
  await applySynthetic4aSchema();

  bianca = await ctx.account();
  giulia = await ctx.account();

  // Create house «Casa Milano» with Bianca (admin) and Giulia (member).
  const created = await bianca.req("POST", "/houses", { name: "Casa Milano", displayName: "Bianca" });
  expect(created.status).toBe(201);
  houseId = created.json.id as string;
  const inv = await bianca.req("POST", `/houses/${houseId}/invites`, {});
  expect(inv.status).toBe(201);
  const joined = await giulia.req("POST", "/houses/join", { token: inv.json.token, displayName: "Giulia" });
  expect(joined.status).toBe(200);

  const cals = (await bianca.req("GET", "/calendars")).json.items as CalendarSummary[];
  biancaPersonalCalId = cals.find((c) => c.owner.kind === "me")!.id;
  houseCalId = cals.find((c) => c.owner.kind === "house" && c.owner.houseId === houseId)!.id;

  const [bRow] = await ctx.db.execute<{ id: string; principal_id: string }>(sql`select id, principal_id from house_members where house_id = ${houseId} and display_name = 'Bianca'`);
  const [gRow] = await ctx.db.execute<{ id: string; principal_id: string }>(sql`select id, principal_id from house_members where house_id = ${houseId} and display_name = 'Giulia'`);
  biancaMemberId = bRow!.id;
  giuliaMemberId = gRow!.id;
  const biancaPrincipalId = bRow!.principal_id;
  const giuliaPrincipalId = gRow!.principal_id;

  const [rec] = await ctx.db.execute<{ id: string; title: string }>(
    sql`select r.id, rv.title from recipes r join recipe_versions rv on rv.id = r.current_version_id where r.visibility in ('public', 'public_curated') and r.status = 'ready' order by r.slug limit 1`,
  );
  publicRecipeId = rec!.id;

  // Insert house undecided meal on day(2) dinner (position 0) with 1 round and 2 options.
  const [uMeal] = await ctx.db.execute<{ id: string }>(sql`
    insert into meals (calendar_id, date, slot, position, kind, title, servings, servings_follow_table, note, created_by_principal_id, updated_by_principal_id, vote_round)
    values (${houseCalId}, ${day(2)}, 'dinner', 0, 'undecided', 'Da decidere', 2, true, 'Cosa scegliamo?', ${biancaPrincipalId}, ${biancaPrincipalId}, 1)
    returning id`);
  undecidedMealId = uMeal!.id;

  await ctx.db.execute(sql`
    insert into meal_option_rounds (meal_id, round, opened_by_principal_id)
    values (${undecidedMealId}, 1, ${biancaPrincipalId})`);

  await ctx.db.execute(sql`
    insert into meal_options (meal_id, round, position, kind, recipe_id, title, dedupe_key, was_meal, proposed_by_principal_id)
    values
      (${undecidedMealId}, 1, 0, 'recipe', ${publicRecipeId}, ${rec!.title}, ${`r:${publicRecipeId}`}, true, ${biancaPrincipalId}),
      (${undecidedMealId}, 1, 1, 'free', null, 'pizza fuori', 't:pizza fuori', false, ${giuliaPrincipalId})`);

  const [guest] = await ctx.db.execute<{ id: string }>(sql`
    insert into meal_guests (meal_id, name, written_by_principal_id)
    values (${undecidedMealId}, 'Luca', ${biancaPrincipalId})
    returning id`);
  undecidedGuestId = guest!.id;

  // Insert existing text comment + future 4a system comment rows on the undecided meal.
  await ctx.db.execute(sql`
    insert into meal_comments (meal_id, kind, actor_member_id, payload, created_at)
    values
      (${undecidedMealId}, 'vote_opened', ${biancaMemberId}, '{"round":1,"title":"pizza fuori"}'::jsonb, now() - interval '4 seconds'),
      (${undecidedMealId}, 'option_added', ${giuliaMemberId}, '{"round":1,"title":"pizza fuori"}'::jsonb, now() - interval '3 seconds'),
      (${undecidedMealId}, 'decided', ${biancaMemberId}, '{"round":1,"how":"chosen","title":"pizza fuori"}'::jsonb, now() - interval '2 seconds'),
      (${undecidedMealId}, 'future_unknown_event', ${giuliaMemberId}, '{"extra":true}'::jsonb, now() - interval '1 second')`);
  await ctx.db.execute(sql`
    insert into meal_comments (meal_id, kind, author_member_id, body, created_at)
    values (${undecidedMealId}, 'text', ${giuliaMemberId}, 'Bon, mi va tutto', now())`);

  // Insert a deleted undecided meal to verify POST /meals/:id/restore answers 409 MEAL_UNDECIDED.
  const [delMeal] = await ctx.db.execute<{ id: string }>(sql`
    insert into meals (calendar_id, date, slot, position, kind, title, servings, servings_follow_table, created_by_principal_id, deleted_at, deleted_by_principal_id, vote_round)
    values (${houseCalId}, ${day(4)}, 'dinner', 0, 'undecided', 'Da decidere', 2, true, ${biancaPrincipalId}, now(), ${biancaPrincipalId}, 1)
    returning id`);
  deletedUndecidedMealId = delMeal!.id;

  // Insert a personal undecided meal in Bianca's personal calendar.
  const [pMeal] = await ctx.db.execute<{ id: string }>(sql`
    insert into meals (calendar_id, date, slot, position, kind, title, servings, servings_follow_table, created_by_principal_id, vote_round)
    values (${biancaPersonalCalId}, ${day(2)}, 'lunch', 0, 'undecided', 'Da decidere', 2, false, ${biancaPrincipalId}, 1)
    returning id`);
  personalUndecidedMealId = pMeal!.id;

  // Create normal meals via HTTP alongside the undecided meal in the same slot and on another day.
  const n1 = await bianca.req("POST", `/calendars/${houseCalId}/meals`, { kind: "free", date: day(2), slot: "dinner", text: "Insalata" });
  expect(n1.status).toBe(201);
  normalSameSlotId = n1.json.id as string;

  const n2 = await bianca.req("POST", `/calendars/${houseCalId}/meals`, { kind: "free", date: day(3), slot: "lunch", text: "Panino" });
  expect(n2.status).toBe(201);
  normalOtherDayId = n2.json.id as string;
});

afterAll(async () => {
  await ctx.dispose();
});

async function assertUndecidedIntact() {
  const [mealRow] = await ctx.db.execute<{ kind: string; title: string; version: number; deleted_at: string | null; vote_round: number }>(
    sql`select kind::text as kind, title, version, deleted_at, vote_round from meals where id = ${undecidedMealId}`,
  );
  expect(mealRow).toMatchObject({ kind: "undecided", title: "Da decidere", version: 0, deleted_at: null, vote_round: 1 });

  const rounds = await ctx.db.execute<{ round: number }>(sql`select round from meal_option_rounds where meal_id = ${undecidedMealId}`);
  expect(rounds).toHaveLength(1);

  const options = await ctx.db.execute<{ title: string; status: string }>(
    sql`select title, status::text as status from meal_options where meal_id = ${undecidedMealId} order by position`,
  );
  expect(options).toHaveLength(2);
  expect(options[1]).toMatchObject({ title: "pizza fuori", status: "open" });

  const guests = await ctx.db.execute<{ id: string }>(sql`select id from meal_guests where meal_id = ${undecidedMealId}`);
  expect(guests).toHaveLength(1);
  expect(guests[0]!.id).toBe(undecidedGuestId);
}

describe("rollback 4a0 against synthetic 4a schema", () => {
  it("reads house and personal («Mie») calendars with undecided meals cleanly (200)", async () => {
    const houseRes = await bianca.req("GET", `/calendars/${houseCalId}/days?from=${day(0)}&to=${day(6)}`);
    expect(houseRes.status).toBe(200);
    const houseDays = CalendarDays.parse(houseRes.json);
    const houseUndecided = houseDays.days.flatMap((d) => d.meals).find((m) => m.id === undecidedMealId);
    expect(houseUndecided).toMatchObject({
      kind: "undecided",
      title: "Da decidere",
      recipe: null,
      warning: null,
      readOnly: false,
    });

    // Personal calendar («Mie») shows both Bianca's personal undecided meal and the house undecided meal.
    const personalRes = await bianca.req("GET", `/calendars/${biancaPersonalCalId}/days?from=${day(0)}&to=${day(6)}`);
    expect(personalRes.status).toBe(200);
    const personalDays = CalendarDays.parse(personalRes.json);
    const personalMeals = personalDays.days.flatMap((d) => d.meals);
    expect(personalMeals.find((m) => m.id === personalUndecidedMealId)).toMatchObject({
      kind: "undecided",
      title: "Da decidere",
      recipe: null,
      warning: null,
      readOnly: false,
    });
    expect(personalMeals.find((m) => m.id === undecidedMealId)).toMatchObject({
      kind: "undecided",
      title: "Da decidere",
      recipe: null,
      warning: null,
      readOnly: true,
    });
  });

  it("reads comments (including future 4a system kinds) and account export without 500", async () => {
    const commentsRes = await bianca.req("GET", `/meals/${undecidedMealId}/comments`);
    expect(commentsRes.status).toBe(200);
    const list = MealCommentList.parse(commentsRes.json);
    expect(list.count).toBe(1);
    expect(list.items.map((c) => c.kind)).toEqual(["vote_opened", "option_added", "decided", "system", "text"]);
    expect(list.items.find((c) => c.kind === "text")?.body).toBe("Bon, mi va tutto");

    // Marking read works even when lastCommentId is a future system comment.
    const markRes = await bianca.req("PUT", `/meals/${undecidedMealId}/comments/read`, { lastCommentId: list.items[3]!.id });
    expect(markRes.status).toBe(200);

    // Account export works for both Bianca (creator + personal undecided) and Giulia (comment author).
    const bExport = await bianca.req("GET", "/me/export");
    expect(bExport.status).toBe(200);
    expect(bExport.json.calendar.meals.some((m: Meal) => m.id === personalUndecidedMealId && m.kind === "undecided")).toBe(true);
    expect(bExport.json.houses[0].mealsPut.some((m: { kind: string; title: string | null }) => m.kind === "undecided" && m.title === "Da decidere")).toBe(true);

    const gExport = await giulia.req("GET", "/me/export");
    expect(gExport.status).toBe(200);
    expect(gExport.json.houses[0].mealComments.some((c: { mealTitle: string; body: string }) => c.mealTitle === "Da decidere" && c.body === "Bon, mi va tutto")).toBe(true);

    // Nightly retention runs cleanly against the 4a schema and leaves live undecided meals/options intact.
    await expect(runRetention(ctx.db, ctx.config, new Date())).resolves.toBeDefined();
    await assertUndecidedIntact();
  });

  it("rejects every mutation on an undecided meal with 409 MEAL_UNDECIDED and preserves options/rounds", async () => {
    const patch = await bianca.req("PATCH", `/meals/${undecidedMealId}`, { expectedVersion: 0, note: "cambio nota" });
    expect(patch.status).toBe(409);
    expect(patch.json.error.code).toBe("MEAL_UNDECIDED");

    const copy = await bianca.req("POST", `/meals/${undecidedMealId}/copy`, { date: day(5), slot: "lunch" });
    expect(copy.status).toBe(409);
    expect(copy.json.error.code).toBe("MEAL_UNDECIDED");

    const swapFirst = await bianca.req("POST", "/meals/swap", {
      first: { id: undecidedMealId, expectedVersion: 0 },
      second: { id: normalOtherDayId, expectedVersion: 0 },
    });
    expect(swapFirst.status).toBe(409);
    expect(swapFirst.json.error.code).toBe("MEAL_UNDECIDED");

    const swapSecond = await bianca.req("POST", "/meals/swap", {
      first: { id: normalOtherDayId, expectedVersion: 0 },
      second: { id: undecidedMealId, expectedVersion: 0 },
    });
    expect(swapSecond.status).toBe(409);
    expect(swapSecond.json.error.code).toBe("MEAL_UNDECIDED");

    const del = await bianca.req("DELETE", `/meals/${undecidedMealId}?expectedVersion=0`);
    expect(del.status).toBe(409);
    expect(del.json.error.code).toBe("MEAL_UNDECIDED");

    const restore = await bianca.req("POST", `/meals/${deletedUndecidedMealId}/restore`);
    expect(restore.status).toBe(409);
    expect(restore.json.error.code).toBe("MEAL_UNDECIDED");

    const tablePut = await bianca.req("PUT", `/meals/${undecidedMealId}/table/me`, { present: false });
    expect(tablePut.status).toBe(409);
    expect(tablePut.json.error.code).toBe("MEAL_UNDECIDED");

    const addGuest = await bianca.req("POST", `/meals/${undecidedMealId}/guests`, { name: "Marco" });
    expect(addGuest.status).toBe(409);
    expect(addGuest.json.error.code).toBe("MEAL_UNDECIDED");

    const delGuest = await bianca.req("DELETE", `/meals/${undecidedMealId}/guests/${undecidedGuestId}`);
    expect(delGuest.status).toBe(409);
    expect(delGuest.json.error.code).toBe("MEAL_UNDECIDED");

    await assertUndecidedIntact();
  });

  it("allows normal meal operations in the same slot without harming the undecided meal or its options", async () => {
    // Create a third meal in the same slot (undecided is pos 0, normalSameSlot is pos 1).
    const created = await bianca.req("POST", `/calendars/${houseCalId}/meals`, { kind: "free", date: day(2), slot: "dinner", text: "Dolce" });
    expect(created.status).toBe(201);
    const thirdId = created.json.id as string;

    // A fourth meal in the same slot is rejected (undecided occupies one of the 3 slots).
    const fourth = await bianca.req("POST", `/calendars/${houseCalId}/meals`, { kind: "free", date: day(2), slot: "dinner", text: "Troppo" });
    expect(fourth.status).toBe(409);
    expect(fourth.json.error.code).toBe("SLOT_FULL");

    // Edit and reorder the normal meal in the same slot.
    const edited = await bianca.req("PATCH", `/meals/${normalSameSlotId}`, { expectedVersion: 0, text: "Insalata mista", position: 0 });
    expect(edited.status).toBe(200);
    expect(edited.json.title).toBe("Insalata mista");

    // Delete the third meal in the same slot (recomputes positions of remaining meals in the slot).
    const deleted = await bianca.req("DELETE", `/meals/${thirdId}?expectedVersion=0`);
    expect(deleted.status).toBe(204);

    // Undecided meal, its version, rounds, options and guests are still completely intact!
    await assertUndecidedIntact();
  });

  it("refuses creating an undecided meal in 4a0 (422)", async () => {
    const res = await bianca.req("POST", `/calendars/${houseCalId}/meals`, { kind: "undecided", date: day(5), slot: "dinner" });
    expect(res.status).toBe(422);
  });
});
