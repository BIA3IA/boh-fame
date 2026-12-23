import { AuthProvider, type Me, PreferencesPatch, Preferences } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { zonedDate } from "@boh/domain";
import { exportBarcodeFoods } from "../barcodes/service.ts";
import { exportCards } from "../pricing/loyalty.ts";
import { twoStoresOf } from "../pricing/two-stores.ts";
import { exportChoices } from "../pricing/preferences.ts";
import { syncHouseTable } from "../calendar/table.ts";
import { forgetAudioOf, transcriberFor } from "../import/transcript.ts";
import { enforceLimit, LIMITS } from "../security/rate-limit.ts";
import { accountInfo } from "./auth.ts";
import { loadPantryDetail } from "./pantries.ts";
import { exportCalendar } from "./calendars.ts";
import { exportComments } from "./meal-comments.ts";
import { exportOptions, exportVotes } from "../calendar/options.ts";
import { loadDetail } from "./recipes.ts";
import { keyStatus } from "../ai/keys.ts";
import { loadDietaryProfile } from "../dietary/service.ts";
import { listSummaries, loadList } from "../lists/service.ts";
import { erasePerson } from "../principals.ts";
import { loadContexts, toSalesContext } from "../pricing/visibility.ts";
import { z } from "zod";
import { AppError, versionConflict } from "../http/errors.ts";
import type { AppEnv, Deps, SessionPrincipal } from "../http/env.ts";
import { jsonBody } from "../http/validate.ts";
import { clearSessionCookie, createGuestSession, hasAccount, requireSession } from "../security/session.ts";
import { inTransaction } from "../transaction.ts";

async function loadPreferences(deps: Deps, principalId: string): Promise<Preferences> {
  const [row] = await deps.db.select().from(s.preferences).where(eq(s.preferences.principalId, principalId));
  if (!row) return { locale: "it-IT", theme: "system", version: 0 };
  return { locale: "it-IT", theme: row.theme, version: row.version };
}

async function me(deps: Deps, session: SessionPrincipal): Promise<Me> {
  const account = session.kind === "guest" ? null : await accountInfo(deps, session.principalId);
  // Only PocketID identities exist in production; a leftover "google" row (a development
  // database from before PocketID) is not an identity anyone can sign in with any more.
  const provider = AuthProvider.safeParse(account?.provider);
  return {
    principalId: session.principalId,
    kind: session.kind,
    expiresAt: session.expiresAt.toISOString(),
    account: account && provider.success ? { provider: provider.data, email: account.email } : null,
    preferences: await loadPreferences(deps, session.principalId),
    personalVoice: hasAccount(session) && deps.config.VOICE_TOKEN !== undefined,
  };
}

export const sessionRoutes = new Hono<AppEnv>()
  .post("/sessions/guest", async (c) => {
    // A new guest is a new principal: limit how many one address can create (spec §23.6).
    if (!c.get("session")) {
      const perHour = c.get("deps").config.GUEST_SESSIONS_PER_HOUR;
      enforceLimit(c, { ...LIMITS.guestSessions, limit: perHour });
    }
    const { session, created } = await createGuestSession(c);
    return c.json(await me(c.get("deps"), session), created ? 201 : 200);
  })
  .get("/me", async (c) => {
    const session = requireSession(c);
    c.header("Cache-Control", "private, no-store");
    return c.json(await me(c.get("deps"), session));
  })
  .patch("/me/preferences", async (c) => {
    const session = requireSession(c);
    const body = await jsonBody(c, PreferencesPatch);
    const { db } = c.get("deps");
    const updated = await db
      .update(s.preferences)
      .set({
        ...(body.theme ? { theme: body.theme } : {}),
        version: sql`${s.preferences.version} + 1`,
        updatedAt: sql`now()`,
      })
      .where(and(eq(s.preferences.principalId, session.principalId), eq(s.preferences.version, body.expectedVersion)))
      .returning();
    if (updated.length === 0) {
      const current = await loadPreferences(c.get("deps"), session.principalId);
      throw versionConflict(current.version);
    }
    return c.json(await loadPreferences(c.get("deps"), session.principalId));
  })
  .get("/me/export", async (c) => {
    const session = requireSession(c);
    const { db } = c.get("deps");
    const pantryRows = await db
      .select({ id: s.pantries.id })
      .from(s.pantries)
      .where(eq(s.pantries.ownerPrincipalId, session.principalId))
      .orderBy(asc(s.pantries.createdAt), asc(s.pantries.id));
    // With their contents: what is in a pantry is personal data too (spec §19.2, §20.2).
    const pantries = [];
    for (const { id } of pantryRows) pantries.push(await loadPantryDetail(db, session.principalId, id, new Date()));
    const ownIds = await db
      .select({ id: s.recipes.id })
      .from(s.recipes)
      .where(eq(s.recipes.ownerPrincipalId, session.principalId))
      .orderBy(asc(s.recipes.createdAt));
    const recipes = [];
    for (const { id } of ownIds) recipes.push(await loadDetail(db, id, session.principalId));
    // Third-party recipes are referenced by id and source, never expanded (spec §16.2).
    const favorites = await db
      .select({ recipeId: s.favorites.recipeId, addedAt: s.favorites.createdAt, sourceKey: s.recipeSources.key, title: s.recipeVersions.title })
      .from(s.favorites)
      .innerJoin(s.recipes, eq(s.recipes.id, s.favorites.recipeId))
      .innerJoin(s.recipeSources, eq(s.recipeSources.id, s.recipes.sourceId))
      .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
      .where(eq(s.favorites.principalId, session.principalId));
    // Bookmarks (docs/algoritmi/import.md §3.3): the link, the title and the image's address.
    const bookmarks = await db
      .select({ url: s.recipeBookmarks.url, title: s.recipeBookmarks.title, imageUrl: s.recipeBookmarks.imageUrl, createdAt: s.recipeBookmarks.createdAt })
      .from(s.recipeBookmarks)
      .where(eq(s.recipeBookmarks.ownerPrincipalId, session.principalId))
      .orderBy(asc(s.recipeBookmarks.createdAt));
    // Barcodes one linked to a food, with the names one typed (docs/algoritmi/codice-a-barre.md §5).
    const barcodes = await exportBarcodeFoods(db, session.principalId);
    // The personal calendar, whole (calendario.md §12). Of the house calendars, below, only the meals one put.
    const calendar = await exportCalendar(db, session.principalId);
    const shoppingLists = [];
    for (const l of await listSummaries(db, session.principalId)) shoppingLists.push(await loadList(db, c.get("deps").config, session.principalId, l.id));
    // History references recipes by id and title snapshot only (spec §16.2).
    const cookingRecords = await db
      .select({
        id: s.cookingRecords.id,
        recipeId: s.cookingRecords.recipeId,
        recipeVersionId: s.cookingRecords.recipeVersionId,
        title: s.cookingRecords.title,
        servings: s.cookingRecords.servings,
        cookedAt: s.cookingRecords.cookedAt,
        feedback: s.cookingRecords.feedback,
        note: s.cookingRecords.note,
        consumption: s.cookingRecords.consumption,
        // Cooked from a calendar (calendario.md §9.1): which meal, never whose or who was there.
        mealId: s.cookingRecords.mealId,
      })
      .from(s.cookingRecords)
      .where(eq(s.cookingRecords.ownerPrincipalId, session.principalId))
      .orderBy(asc(s.cookingRecords.cookedAt));
    const cookingProgress = await db
      .select({ recipeVersionId: s.cookingProgress.recipeVersionId, stepIndex: s.cookingProgress.stepIndex, timers: s.cookingProgress.timers, updatedAt: s.cookingProgress.updatedAt })
      .from(s.cookingProgress)
      .where(eq(s.cookingProgress.principalId, session.principalId));
    // Group rooms (M5): only what this person put in. Other members' names, votes and
    // shares are theirs, not part of this export.
    const memberships = await db
      .select({
        memberId: s.roomMembers.id,
        roomId: s.rooms.id,
        roomName: s.rooms.name,
        mode: s.rooms.mode,
        role: s.roomMembers.role,
        state: s.roomMembers.state,
        displayName: s.roomMembers.displayName,
        constraints: s.roomMembers.constraints,
        joinedAt: s.roomMembers.joinedAt,
        leftAt: s.roomMembers.leftAt,
      })
      .from(s.roomMembers)
      .innerJoin(s.rooms, eq(s.rooms.id, s.roomMembers.roomId))
      .where(eq(s.roomMembers.principalId, session.principalId))
      .orderBy(asc(s.roomMembers.joinedAt));
    const rooms = [];
    for (const { memberId, ...m } of memberships) {
      const [sharedItems, votes, wheelPick] = await Promise.all([
        db
          .select({ ingredientId: s.roomSharedItems.ingredientId, quantityState: s.roomSharedItems.quantityState, quantity: s.roomSharedItems.quantity, unit: s.roomSharedItems.unit })
          .from(s.roomSharedItems)
          .where(eq(s.roomSharedItems.memberId, memberId)),
        db
          .select({ roundId: s.votes.roundId, candidateTitle: sql<string>`${s.roundCandidates.summary}->>'title'`, value: s.votes.value, updatedAt: s.votes.updatedAt })
          .from(s.votes)
          .innerJoin(s.roundCandidates, eq(s.roundCandidates.id, s.votes.candidateId))
          .where(eq(s.votes.memberId, memberId)),
        db.select({ kind: s.wheelPicks.kind, title: s.wheelPicks.title, recipeId: s.wheelPicks.recipeId }).from(s.wheelPicks).where(eq(s.wheelPicks.memberId, memberId)),
      ]);
      rooms.push({ ...m, sharedItems, votes, wheelPick: wheelPick[0] ?? null });
    }
    // Houses (docs/algoritmi/condivisione.md §6.4): one's name and role, and only the rows one
    // wrote or ticked. Never the whole house, never anything personal of the others.
    const houseRows = await db
      .select({
        houseId: s.houses.id,
        houseName: s.houses.name,
        memberId: s.houseMembers.id,
        displayName: s.houseMembers.displayName,
        role: s.houseMembers.role,
        state: s.houseMembers.state,
        joinedAt: s.houseMembers.joinedAt,
        leftAt: s.houseMembers.leftAt,
        removedAt: s.houseMembers.removedAt,
      })
      .from(s.houseMembers)
      .innerJoin(s.houses, eq(s.houses.id, s.houseMembers.houseId))
      .where(eq(s.houseMembers.principalId, session.principalId))
      .orderBy(asc(s.houseMembers.joinedAt));
    const houses = [];
    for (const { memberId, ...h } of houseRows) {
      const authored = await db
        .select({
          listName: s.shoppingLists.name,
          name: s.shoppingItems.name,
          quantityText: s.shoppingItems.quantityText,
          version: s.shoppingItems.version,
          addedByMe: sql<boolean>`${s.shoppingItems.createdByPrincipalId} = ${session.principalId}`,
          checked: s.shoppingItems.checked,
          checkedAt: s.shoppingItems.checkedAt,
          checkedByMe: sql<boolean>`${s.shoppingItems.checkedByPrincipalId} = ${session.principalId}`,
          createdAt: s.shoppingItems.createdAt,
        })
        .from(s.shoppingItems)
        .innerJoin(s.shoppingLists, eq(s.shoppingLists.id, s.shoppingItems.listId))
        .where(
          and(
            eq(s.shoppingLists.houseId, h.houseId),
            or(eq(s.shoppingItems.createdByPrincipalId, session.principalId), eq(s.shoppingItems.checkedByPrincipalId, session.principalId)),
          ),
        )
        .orderBy(asc(s.shoppingItems.createdAt));
      // The meals one put in the house calendar (calendario.md §12), with the same rule as the rows:
      // once someone changed a meal, its text may be theirs, so only the fact stays.
      const mealsPut = await db
        .select({ date: s.meals.date, slot: s.meals.slot, kind: s.meals.kind, title: s.meals.title, note: s.meals.note, version: s.meals.version, createdAt: s.meals.createdAt })
        .from(s.meals)
        .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
        .where(and(eq(s.calendars.houseId, h.houseId), eq(s.meals.createdByPrincipalId, session.principalId), isNull(s.meals.deletedAt)))
        .orderBy(asc(s.meals.date), asc(s.meals.createdAt));
      // The recipes one shares with the house: they are one's own (condivisione.md §3.4).
      const recipesShared = await db
        .select({ recipeId: s.houseRecipeShares.recipeId, title: s.recipeVersions.title, sharedAt: s.houseRecipeShares.createdAt })
        .from(s.houseRecipeShares)
        .innerJoin(s.houseMembers, eq(s.houseMembers.id, s.houseRecipeShares.sharedByMemberId))
        .innerJoin(s.recipes, eq(s.recipes.id, s.houseRecipeShares.recipeId))
        .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
        .where(and(eq(s.houseRecipeShares.houseId, h.houseId), eq(s.houseMembers.principalId, session.principalId)))
        .orderBy(asc(s.houseRecipeShares.createdAt));
      houses.push({
        ...h,
        // In a house everyone edits every row (§6.1): once a row changed after it was added, its
        // text may be someone else's, so the export keeps only the fact that it was added (§6.4).
        rowsAdded: authored
          .filter((r) => r.addedByMe)
          .map(({ listName, name, quantityText, version, createdAt }) =>
            version === 0 ? { listName, name, quantityText, createdAt, changedLater: false } : { listName, name: null, quantityText: null, createdAt, changedLater: true },
          ),
        rowsTicked: authored.filter((r) => r.checkedByMe && r.checked).map(({ listName, name, checkedAt }) => ({ listName, name, checkedAt })),
        mealsPut: mealsPut.map(({ version, date, slot, kind, title, note, createdAt }) =>
          version === 0 ? { date, slot, kind, title, note, createdAt, changedLater: false } : { date: null, slot: null, kind, title: null, note: null, createdAt, changedLater: true },
        ),
        recipesShared,
        // One's own comments on the house meals (calendario.md §7.5): they are one's own words.
        mealComments: await exportComments(db, h.houseId, memberId, h.state === "active"),
        // The options one proposed for its meals to be decided (calendario-proposte.md §11).
        mealOptions: await exportOptions(db, { houseId: h.houseId, proposedBy: session.principalId }, h.state === "active"),
        // One's own «Mi va», with the option's saved title.
        mealVotes: await exportVotes(db, h.houseId, memberId, h.state === "active"),
      });
    }
    // Own stores, typed in or chosen nearby: where someone shops is personal too. Their prices
    // are not repeated here; a chosen shop's address is public OpenStreetMap data.
    const stores = (await loadContexts(db, eq(s.salesContexts.ownerPrincipalId, session.principalId), 1_000)).map((r) => toSalesContext(r));
    c.header("Cache-Control", "private, no-store");
    c.header("Content-Disposition", 'attachment; filename="boh-fame-export.json"');
    return c.json({
      exportedAt: new Date().toISOString(),
      principal: { id: session.principalId, kind: session.kind, expiresAt: session.expiresAt.toISOString() },
      // Identity data kept for an account: provider, email, dates. The provider subject id stays server-side.
      account: await accountInfo(c.get("deps"), session.principalId),
      preferences: await loadPreferences(c.get("deps"), session.principalId),
      // Allergies and foods not eaten: an account's only (guests have none).
      dietary: await loadDietaryProfile(db, session.principalId),
      // Provider, last 4 characters, date and state: the key itself never leaves the server.
      aiKey: (await keyStatus(db, c.get("deps").config.AI_KEYS_SECRET, session.principalId)).key,
      pantries,
      recipes,
      bookmarks,
      barcodes,
      loyaltyCards: await exportCards(db, session.principalId),
      twoStores: await twoStoresOf(db, session.principalId),
      chosenProducts: await exportChoices(db, session.principalId),
      favorites,
      calendar,
      mealComments: await exportComments(db, null, session.principalId, true),
      shoppingLists,
      cookingRecords,
      cookingProgress,
      rooms,
      houses,
      stores,
    });
  })
  .delete("/me/data", async (c) => {
    const session = requireSession(c);
    await jsonBody(c, z.object({ confirm: z.literal(true) }));
    const deps = c.get("deps");
    // Audio still waiting at the transcriber goes first (its 2-hour sweep is the backstop).
    await forgetAudioOf(deps.db, transcriberFor(deps), session.principalId);
    // Cascades remove sessions, preferences, private resources and, for an account,
    // its identities: the account is gone and signing in again starts from zero (spec §23.7).
    // In one transaction with the sessions: if it fails they are still signed in, and can try again.
    const houses = await deps.db
      .select({ houseId: s.houseMembers.houseId })
      .from(s.houseMembers)
      .where(and(eq(s.houseMembers.principalId, session.principalId), eq(s.houseMembers.state, "active")));
    const deleted = await erasePerson(deps.db, session.principalId);
    if (deleted === 0) throw new AppError(404, "NOT_FOUND", "Non abbiamo trovato i tuoi dati.");
    // Their member rows went with the account, «Non ci sono» included: the open meals of their
    // houses that follow the table count one less (calendario.md §12). Each house on its own, after.
    const today = zonedDate(deps.now?.() ?? new Date());
    for (const { houseId } of houses) await inTransaction(deps.db, (tx) => syncHouseTable(tx, houseId, today));
    clearSessionCookie(c);
    return c.body(null, 204);
  });
