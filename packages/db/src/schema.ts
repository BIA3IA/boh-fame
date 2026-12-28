import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();
const version = () => integer("version").notNull().default(0);

// ---------------------------------------------------------------------------
// Identity and personal data (spec §19.2)
// ---------------------------------------------------------------------------

export const principalKind = pgEnum("principal_kind", ["guest", "account", "operator"]);

export const principals = pgTable(
  "principals",
  {
    id: id(),
    kind: principalKind("kind").notNull(),
    createdAt: createdAt(),
    lastActiveAt: timestamp("last_active_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  // Retention cleanup (spec §23.7) scans by expiry.
  (t) => [index("principals_expires_idx").on(t.expiresAt)],
);

export const sessions = pgTable(
  "sessions",
  {
    id: id(),
    principalId: uuid("principal_id")
      .notNull()
      .references(() => principals.id, { onDelete: "cascade" }),
    /** SHA-256 of the cookie token. The token itself is never stored (spec §23.1). */
    tokenHash: text("token_hash").notNull(),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("sessions_token_hash_uq").on(t.tokenHash),
    index("sessions_principal_idx").on(t.principalId),
    index("sessions_expires_idx").on(t.expiresAt),
  ],
);

export const theme = pgEnum("theme", ["system", "dark", "light"]);

/** Reg. (UE) 1169/2011, allegato II; the same list as ALLERGEN_KEYS in @boh/contracts. */
export const allergen = pgEnum("allergen", [
  "glutine",
  "latte",
  "uova",
  "frutta_a_guscio",
  "arachidi",
  "soia",
  "pesce",
  "crostacei",
  "molluschi",
  "sedano",
  "senape",
  "sesamo",
  "solfiti",
  "lupini",
]);

export const preferences = pgTable("preferences", {
  principalId: uuid("principal_id")
    .primaryKey()
    .references(() => principals.id, { onDelete: "cascade" }),
  locale: text("locale").notNull().default("it-IT"),
  theme: theme("theme").notNull().default("system"),
  /** Allergies of an account (spec §9.7, §19.2 private_constraints): hard, private. */
  allergens: allergen("allergens").array().notNull().default(sql`'{}'::allergen[]`),
  version: version(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * A pantry belongs to exactly one owner: a person or a house, never both
 * (docs/algoritmi/condivisione.md §3.4). Who created it is only information.
 */
export const pantries = pgTable(
  "pantries",
  {
    id: id(),
    ownerPrincipalId: uuid("owner_principal_id").references(() => principals.id, { onDelete: "cascade" }),
    houseId: uuid("house_id").references((): AnyPgColumn => houses.id, { onDelete: "cascade" }),
    createdByPrincipalId: uuid("created_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("pantries_owner_updated_idx").on(t.ownerPrincipalId, t.updatedAt),
    index("pantries_house_idx").on(t.houseId),
    check("pantries_name_len", sql`char_length(${t.name}) between 1 and 80`),
    check("pantries_one_owner", sql`num_nonnulls(${t.ownerPrincipalId}, ${t.houseId}) = 1`),
  ],
);

// ---------------------------------------------------------------------------
// Sources (spec §8.3) and price providers (spec §19.4)
// ---------------------------------------------------------------------------

export const sourceStatus = pgEnum("source_status", ["disabled", "evaluating", "enabled", "degraded"]);

export const recipeSources = pgTable("recipe_sources", {
  id: id(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  allowedHosts: text("allowed_hosts").array().notNull(),
  status: sourceStatus("status").notNull().default("disabled"),
  permissions: jsonb("permissions").notNull(),
  limits: jsonb("limits").notNull(),
  rightsReference: text("rights_reference"),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  parserVersion: text("parser_version"),
  version: version(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const priceProviders = pgTable("price_providers", {
  id: id(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  adapter: text("adapter").notNull(),
  status: sourceStatus("status").notNull().default("disabled"),
  isDemo: boolean("is_demo").notNull().default(false),
  capabilities: jsonb("capabilities").notNull().default(sql`'[]'::jsonb`),
  policy: jsonb("policy").notNull().default(sql`'{}'::jsonb`),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  /** Last failed refresh and its classified error (no URLs, no payloads). */
  lastFailureAt: timestamp("last_failure_at", { withTimezone: true }),
  lastError: text("last_error"),
  notes: text("notes"),
  version: version(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const retailers = pgTable("retailers", {
  id: id(),
  name: text("name").notNull(),
  createdAt: createdAt(),
});

export const stores = pgTable(
  "stores",
  {
    id: id(),
    retailerId: uuid("retailer_id").references(() => retailers.id),
    name: text("name").notNull(),
    address: text("address"),
    city: text("city"),
    postalCode: text("postal_code"),
    ownerPrincipalId: uuid("owner_principal_id").references(() => principals.id, { onDelete: "cascade" }),
    /**
     * The OpenStreetMap shop this store is (`node/123`): one public row per shop,
     * shared by everybody who chose it nearby (docs/decisions.md, «Negozi vicini»).
     */
    osmId: text("osm_id"),
    /** Where the shop is, for how far two of them are (docs/algoritmi/spesa.md A.7). Null: not known. */
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("stores_city_idx").on(t.city),
    index("stores_postal_idx").on(t.postalCode),
    uniqueIndex("stores_osm_id_uq").on(t.osmId).where(sql`${t.osmId} is not null`),
    check("stores_position", sql`(${t.latitude} is null) = (${t.longitude} is null)`),
    check("stores_osm_public", sql`${t.osmId} is null or ${t.ownerPrincipalId} is null`),
  ],
);

export const channel = pgEnum("channel", ["physical", "online"]);
export const fulfillment = pgEnum("fulfillment", ["in_store", "pickup", "delivery"]);
export const scope = pgEnum("scope", ["public", "private"]);
export const dataSourceType = pgEnum("data_source_type", ["provider", "manual", "reference_estimate", "demo"]);

export const salesContexts = pgTable(
  "sales_contexts",
  {
    id: id(),
    providerId: uuid("provider_id").references(() => priceProviders.id),
    storeId: uuid("store_id").references(() => stores.id),
    /**
     * A chain's price list: it belongs to every store of this chain and to none in particular, so nobody
     * can choose it. A store a person added reads it beside its own prices (docs/algoritmi/spesa.md §6.1).
     */
    retailerId: uuid("retailer_id").references(() => retailers.id),
    area: text("area"),
    channel: channel("channel").notNull(),
    fulfillment: fulfillment("fulfillment"),
    currency: text("currency").notNull().default("EUR"),
    scope: scope("scope").notNull(),
    ownerPrincipalId: uuid("owner_principal_id").references(() => principals.id, { onDelete: "cascade" }),
    dataMode: dataSourceType("data_mode").notNull(),
    /** The provider's own id for this place (Open Prices location id): refreshes upsert on it. */
    externalId: text("external_id"),
    createdAt: createdAt(),
  },
  (t) => [
    index("sales_contexts_owner_idx").on(t.ownerPrincipalId),
    // A person has one store per physical shop: choosing a nearby shop twice finds the first.
    uniqueIndex("sales_contexts_owner_store_uq").on(t.ownerPrincipalId, t.storeId).where(sql`${t.ownerPrincipalId} is not null and ${t.storeId} is not null`),
    uniqueIndex("sales_contexts_provider_external_uq").on(t.providerId, t.externalId).where(sql`${t.externalId} is not null`),
    // One list per chain: two would show the same product twice.
    uniqueIndex("sales_contexts_retailer_uq").on(t.retailerId).where(sql`${t.retailerId} is not null`),
    check("sales_contexts_store_or_area", sql`${t.storeId} is not null or ${t.area} is not null or ${t.retailerId} is not null`),
    check("sales_contexts_chain_list", sql`${t.retailerId} is null or (${t.storeId} is null and ${t.scope} = 'public')`),
    check("sales_contexts_private_owner", sql`${t.scope} = 'public' or ${t.ownerPrincipalId} is not null`),
    check("sales_contexts_currency", sql`${t.currency} = 'EUR'`),
  ],
);

/**
 * Answers of OpenStreetMap services (Overpass shops of an area cell, Nominatim places
 * of a typed search), kept for days as their usage policies ask. Keys never hold a
 * person's position: a cell centre, or a hash of the typed words. Not personal data:
 * no principal, no time of a person's search (spec §23.7).
 */
export const placeCache = pgTable(
  "place_cache",
  {
    key: text("key").primaryKey(),
    kind: text("kind").notNull(),
    payload: jsonb("payload").notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("place_cache_expires_idx").on(t.expiresAt),
    // Choosing a shop finds it by OSM id in the cached areas (payload @> [{"osmId": …}]).
    index("place_cache_payload_idx").using("gin", t.payload.op("jsonb_path_ops")).where(sql`${t.kind} = 'overpass'`),
    check("place_cache_kind", sql`${t.kind} in ('overpass', 'nominatim')`),
  ],
);

// ---------------------------------------------------------------------------
// Recipes and normalization (spec §19.3)
// ---------------------------------------------------------------------------

const NIL_UUID = sql.raw("'00000000-0000-0000-0000-000000000000'::uuid");
const qty = (name: string) => numeric(name, { precision: 20, scale: 6 });

export const dimension = pgEnum("dimension", ["mass", "volume", "count"]);
export const unit = pgEnum("unit", ["mg", "g", "kg", "ml", "cl", "l", "piece"]);
/**
 * public_curated: the project's own catalog (no owner; development and test data only since 18/12/2026).
 * public: an owned recipe everyone can read (every saved import, own recipes made public).
 */
export const recipeVisibility = pgEnum("recipe_visibility", ["public_curated", "private", "room_shared", "public"]);
export const recipeStatus = pgEnum("recipe_status", ["draft", "needs_review", "ready", "archived"]);
export const difficulty = pgEnum("difficulty", ["very_easy", "easy", "medium", "hard", "unknown"]);
export const yieldKind = pgEnum("yield_kind", ["servings", "pieces", "weight", "unknown"]);
export const quantityKind = pgEnum("quantity_kind", ["exact", "range", "to_taste", "unspecified"]);
export const scalingStrategy = pgEnum("scaling_strategy", ["linear", "fixed", "to_taste", "manual"]);
export const resolutionStatus = pgEnum("resolution_status", ["confirmed", "inferred", "unresolved"]);
export const tagType = pgEnum("tag_type", ["category", "occasion", "attribute"]);
export const aliasStatus = pgEnum("alias_status", ["approved", "pending", "rejected"]);

/**
 * Where an ingredient is bought, and the department of a shopping row: the same values as the
 * contracts' `Department`. The last three arrived with the catalogue (docs/algoritmi/alimenti.md
 * §7.3, decision 6) in migration 0015, and only the seed and the API write them, never a migration
 * (Postgres does not let the transaction that adds an enum value use it). A release before step 3
 * of §10 reads one on a shopping row as «altro».
 */
export const department = pgEnum("department", [
  "ortofrutta",
  "carne_pesce",
  "latticini_uova",
  "dispensa",
  "surgelati",
  "altro",
  "pane_forno",
  "bevande",
  "spezie_condimenti",
]);
/** approved: in the catalogue. pending: proposed by someone, private until approved. merged: redirects to another (alimenti.md §3.4, §3.6). */
export const ingredientStatus = pgEnum("ingredient_status", ["approved", "pending", "merged"]);
/** What an alias is (alimenti.md §4.3): for quality and the seed, it never changes the match. */
export const aliasKind = pgEnum("alias_kind", ["sinonimo", "plurale", "abbreviazione", "regionale", "refuso"]);
/** Who wrote an alias (alimenti.md §3.5): the seed deletes only its own public ones. */
export const aliasSource = pgEnum("alias_source", ["seed", "operatore", "utente", "wikidata"]);
/** Size a conversion is for (alimenti.md §5.2): «uovo medio ≈ 50 g». */
export const conversionSize = pgEnum("conversion_size", ["small", "medium", "large"]);
/** How a recipe line reached its ingredient (alimenti.md §6.6): alias, declared variety, fuzzy search, a person. */
export const matchMethod = pgEnum("match_method", ["alias", "variety", "fuzzy", "person"]);

/** Canonical ingredient (spec §9.1): not a product, not a barcode. */
export const ingredients = pgTable("ingredients", {
  id: id(),
  key: text("key").notNull().unique(),
  canonicalName: text("canonical_name").notNull(),
  baseDimension: dimension("base_dimension"),
  attributes: jsonb("attributes").notNull().default(sql`'{}'::jsonb`),
  /**
   * Safety metadata (spec §19.3): the allergens it contains. null = not reviewed,
   * so unknown: a recipe with it is never "compatible" with an allergy.
   */
  allergens: allergen("allergens").array(),
  /** "May contain": generic products that are often made with it (olio di semi → arachidi). */
  mayContain: allergen("may_contain").array().notNull().default(sql`'{}'::allergen[]`),
  /**
   * Months (1–12) when this fruit or vegetable is in season in Italy, curated by hand in the seed.
   * Null when it has no season (pantry staples) or nobody wrote one: unknown stays neutral in
   * the picks of the day (docs/decisions.md «La ricetta di oggi»).
   */
  seasonMonths: integer("season_months").array(),
  // Catalogue columns (docs/algoritmi/alimenti.md §3.1, §10 step 1). Empty or defaulted: nothing
  // writes the new states yet (step 9), and the code that reads them comes one release earlier.
  /** «uova» for «uovo», to write «2 uova» when scaling (§4.2). null = same as the name, or not written yet. */
  pluralName: text("plural_name"),
  /** Family (§3.2): «latte intero» → «latte». A tree, never a cycle: the seed checks it (§10 step 7). */
  parentId: uuid("parent_id").references((): AnyPgColumn => ingredients.id),
  /** A line on the parent accepts this child: only without extra allergens, the seed sets it (§3.2, §10 step 7). */
  acceptedByParent: boolean("accepted_by_parent").notNull().default(false),
  /**
   * Declared varieties and provenances (§6.3), a closed list written by the seed: «cuore di bue» for
   * pomodoro, «di Tropea» for cipolla rossa. null = none declared.
   */
  varieties: text("varieties").array(),
  /**
   * Where it is bought (§7.3), written by the seed from `seed-data/ingredients.json` (§10 step 3).
   * null = not written yet: the shopping list falls back to the frozen map in the code for one release.
   */
  department: department("department"),
  /** Staple (§7.5): quick add in the pantry, counted apart. Never presumed owned, never free. */
  isBase: boolean("is_base").notNull().default(false),
  /**
   * Suggested shelf life (§7.4), only to propose a date the person confirms: per place (fridge,
   * pantry, freezer) and state (closed, open), minimum and maximum days. null = no suggestion.
   */
  shelfLife: jsonb("shelf_life"),
  /** Reviewed by hand (§7.6), never derived from the family. null = not reviewed: «da controllare». */
  vegetarian: boolean("vegetarian"),
  vegan: boolean("vegan"),
  status: ingredientStatus("status").notNull().default("approved"),
  /** null = public catalogue. A private ingredient is visible only to its owner (§3.4). */
  ownerPrincipalId: uuid("owner_principal_id").references(() => principals.id, { onDelete: "cascade" }),
  /** Set when merged (§3.6): readers follow it. Never itself (a check); never a chain, which the merge code will ensure (§10 step 9). */
  mergedIntoId: uuid("merged_into_id").references((): AnyPgColumn => ingredients.id),
  /** Where its aliases came from, e.g. {"wikidata": "Q…"} (§3.1). */
  externalRefs: jsonb("external_refs").notNull().default(sql`'{}'::jsonb`),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index("ingredients_parent_idx").on(t.parentId),
  index("ingredients_owner_idx").on(t.ownerPrincipalId),
  index("ingredients_merged_into_idx").on(t.mergedIntoId),
  check("ingredients_no_self_redirect", sql`${t.mergedIntoId} <> ${t.id}`),
  check("ingredients_no_self_parent", sql`${t.parentId} <> ${t.id}`),
  check("ingredients_merged_redirect", sql`(${t.status} = 'merged') = (${t.mergedIntoId} is not null)`),
  check("ingredients_accepted_needs_parent", sql`${t.parentId} is not null or not ${t.acceptedByParent}`),
  check("ingredients_shelf_life_object", sql`${t.shelfLife} is null or jsonb_typeof(${t.shelfLife}) = 'object'`),
  check("ingredients_external_refs_object", sql`jsonb_typeof(${t.externalRefs}) = 'object'`),
]);

/** Catalogue ingredients an account does not eat (spec §9.7): a hard constraint, private. */
export const avoidedIngredients = pgTable(
  "avoided_ingredients",
  {
    principalId: uuid("principal_id")
      .notNull()
      .references(() => principals.id, { onDelete: "cascade" }),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => ingredients.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.principalId, t.ingredientId] })],
);

/**
 * Reviewed synonyms. The same alias may point to several ingredients: that is an
 * ambiguity to show, never one to resolve implicitly (spec §19.3).
 */
export const ingredientAliases = pgTable(
  "ingredient_aliases",
  {
    id: id(),
    aliasNormalized: text("alias_normalized").notNull(),
    locale: text("locale").notNull().default("it"),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => ingredients.id, { onDelete: "cascade" }),
    scope: scope("scope").notNull().default("public"),
    ownerPrincipalId: uuid("owner_principal_id").references(() => principals.id, { onDelete: "cascade" }),
    status: aliasStatus("status").notNull().default("approved"),
    /** null = not classified yet (alimenti.md §4.3). */
    kind: aliasKind("kind"),
    /** null = unknown, written by a release before this column: the seed never deletes those. */
    source: aliasSource("source"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("ingredient_aliases_uq").on(t.aliasNormalized, t.ingredientId, t.ownerPrincipalId).nullsNotDistinct(),
    index("ingredient_aliases_alias_idx").on(t.aliasNormalized),
    check("ingredient_aliases_private_owner", sql`(${t.scope} = 'public') = (${t.ownerPrincipalId} is null)`),
  ],
);

export const aliasProposalDecision = pgEnum("alias_proposal_decision", ["dismissed", "restored"]);

/**
 * The operator's «Scarta» and its «Annulla» on a proposed synonym (alimenti.md §3.4), per
 * normalized name + ingredient. Append-only: the row with the highest id decides, so people's
 * private aliases are never touched. The id is an identity, not a uuid, because it gives the order.
 */
export const aliasDismissals = pgTable(
  "alias_dismissals",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    aliasNormalized: text("alias_normalized").notNull(),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => ingredients.id, { onDelete: "cascade" }),
    decision: aliasProposalDecision("decision").notNull(),
    actorPrincipalId: uuid("actor_principal_id").references(() => principals.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("alias_dismissals_pair_idx").on(t.aliasNormalized, t.ingredientId, t.id),
    index("alias_dismissals_ingredient_idx").on(t.ingredientId),
  ],
);

export const recipes = pgTable(
  "recipes",
  {
    id: id(),
    /** null for public curated recipes; otherwise the owner (the only one who can edit it). */
    ownerPrincipalId: uuid("owner_principal_id").references(() => principals.id, { onDelete: "cascade" }),
    visibility: recipeVisibility("visibility").notNull(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => recipeSources.id),
    canonicalUrl: text("canonical_url"),
    /** Stable key inside the source (seed slug, external id). */
    externalId: text("external_id"),
    slug: text("slug").notNull(),
    status: recipeStatus("status").notNull().default("ready"),
    /** Set right after the first revision is inserted, in the same transaction. */
    currentVersionId: uuid("current_version_id").references((): AnyPgColumn => recipeVersions.id, { onDelete: "set null" }),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("recipes_owner_idx").on(t.ownerPrincipalId),
    index("recipes_visibility_idx").on(t.visibility, t.status),
    // Dedupe per scope (spec §8.6): the public catalog counts as one scope (null owner).
    uniqueIndex("recipes_source_external_uq")
      .on(t.sourceId, t.externalId, sql`coalesce(${t.ownerPrincipalId}, ${NIL_UUID})`)
      .where(sql`${t.externalId} is not null`),
    uniqueIndex("recipes_url_scope_uq")
      .on(t.canonicalUrl, sql`coalesce(${t.ownerPrincipalId}, ${NIL_UUID})`)
      .where(sql`${t.canonicalUrl} is not null`),
    // One public recipe per source page (docs/decisions.md, 18/12/2026): a second import links to it.
    uniqueIndex("recipes_public_url_uq").on(t.canonicalUrl).where(sql`${t.visibility} = 'public' and ${t.canonicalUrl} is not null`),
    check("recipes_owner_visibility", sql`(${t.visibility} = 'public_curated') = (${t.ownerPrincipalId} is null)`),
  ],
);

/** Immutable revision: never updated in place (spec §19.1). */
export const recipeVersions = pgTable(
  "recipe_versions",
  {
    id: id(),
    recipeId: uuid("recipe_id")
      .notNull()
      .references(() => recipes.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    language: text("language").notNull().default("it"),
    author: text("author"),
    yieldRaw: text("yield_raw"),
    yieldKind: yieldKind("yield_kind").notNull(),
    yieldValue: qty("yield_value"),
    prepMinutes: integer("prep_minutes"),
    cookMinutes: integer("cook_minutes"),
    restMinutes: integer("rest_minutes"),
    activeMinutes: integer("active_minutes"),
    totalMinutes: integer("total_minutes"),
    totalIsDerived: boolean("total_is_derived").notNull().default(false),
    difficulty: difficulty("difficulty").notNull().default("unknown"),
    imageUrl: text("image_url"),
    imageAlt: text("image_alt"),
    /** Adapter, parser version, import date, content hash... (spec §7.2 Provenienza). */
    provenance: jsonb("provenance").notNull().default(sql`'{}'::jsonb`),
    contentHash: text("content_hash").notNull(),
    createdByPrincipalId: uuid("created_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("recipe_versions_revision_uq").on(t.recipeId, t.revision),
    check("recipe_versions_title_len", sql`char_length(${t.title}) between 1 and 160`),
    check("recipe_versions_yield_unknown", sql`${t.yieldKind} <> 'unknown' or ${t.yieldValue} is null`),
    check("recipe_versions_yield_positive", sql`${t.yieldValue} is null or ${t.yieldValue} > 0`),
  ],
);

export const recipeIngredients = pgTable(
  "recipe_ingredients",
  {
    id: id(),
    recipeVersionId: uuid("recipe_version_id")
      .notNull()
      .references(() => recipeVersions.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    section: text("section"),
    rawText: text("raw_text").notNull(),
    name: text("name").notNull(),
    ingredientId: uuid("ingredient_id").references(() => ingredients.id),
    resolutionStatus: resolutionStatus("resolution_status").notNull().default("unresolved"),
    quantityKind: quantityKind("quantity_kind").notNull(),
    quantityMin: qty("quantity_min"),
    quantityMax: qty("quantity_max"),
    unit: unit("unit"),
    unitText: text("unit_text"),
    preparationNote: text("preparation_note"),
    optional: boolean("optional").notNull().default(false),
    alternativeGroup: text("alternative_group"),
    scaling: scalingStrategy("scaling").notNull().default("linear"),
    /** How the line reached its ingredient (alimenti.md §6.6). null = matched before this was recorded. */
    matchMethod: matchMethod("match_method"),
    /** Version of the matcher that matched it, to redo the sums and measure. null = before this was recorded. */
    matcherVersion: integer("matcher_version"),
    /**
     * «Da rivedere» (alimenti.md §6.8): set by the re-reading job when a line matched without asking
     * would now go elsewhere. The ingredient never moves by itself; the owner keeps it or picks one
     * of these. null = not marked; an empty array = marked, with nothing to propose.
     */
    reviewCandidateIds: uuid("review_candidate_ids").array(),
    /** When the job marked it; null together with `reviewCandidateIds`. */
    reviewMarkedAt: timestamp("review_marked_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("recipe_ingredients_position_uq").on(t.recipeVersionId, t.position),
    index("recipe_ingredients_ingredient_idx").on(t.ingredientId),
    check("recipe_ingredients_qty_nonneg", sql`coalesce(${t.quantityMin}, 0) >= 0 and coalesce(${t.quantityMax}, 0) >= 0`),
    check("recipe_ingredients_qty_order", sql`${t.quantityMin} is null or ${t.quantityMax} is null or ${t.quantityMin} <= ${t.quantityMax}`),
    check(
      "recipe_ingredients_qty_kind",
      sql`(${t.quantityKind} in ('exact', 'range')) = (${t.quantityMin} is not null and ${t.quantityMax} is not null)`,
    ),
    check("recipe_ingredients_review_marked", sql`(${t.reviewCandidateIds} is null) = (${t.reviewMarkedAt} is null)`),
  ],
);

/**
 * A person's own correction of a line in someone else's public recipe (alimenti.md §3.4, decision 13):
 * it counts only in their costs and lists, never changes the recipe or the public mapping, and is
 * also a proposal for the operator's queue (review_status).
 */
export const recipeIngredientCorrections = pgTable(
  "recipe_ingredient_corrections",
  {
    id: id(),
    principalId: uuid("principal_id")
      .notNull()
      .references(() => principals.id, { onDelete: "cascade" }),
    recipeIngredientId: uuid("recipe_ingredient_id")
      .notNull()
      .references(() => recipeIngredients.id, { onDelete: "cascade" }),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => ingredients.id),
    reviewStatus: aliasStatus("review_status").notNull().default("pending"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("recipe_ingredient_corrections_uq").on(t.principalId, t.recipeIngredientId),
    index("recipe_ingredient_corrections_line_idx").on(t.recipeIngredientId),
    index("recipe_ingredient_corrections_ingredient_idx").on(t.ingredientId),
  ],
);

export const recipeSteps = pgTable(
  "recipe_steps",
  {
    id: id(),
    recipeVersionId: uuid("recipe_version_id")
      .notNull()
      .references(() => recipeVersions.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    section: text("section"),
    text: text("text").notNull(),
    timerSeconds: integer("timer_seconds"),
  },
  (t) => [uniqueIndex("recipe_steps_position_uq").on(t.recipeVersionId, t.position)],
);

export const tags = pgTable(
  "tags",
  {
    id: id(),
    type: tagType("type").notNull(),
    slug: text("slug").notNull(),
    label: text("label").notNull(),
  },
  (t) => [uniqueIndex("tags_type_slug_uq").on(t.type, t.slug)],
);

/** Tags belong to a revision, so an old revision keeps its taxonomy. */
export const recipeVersionTags = pgTable(
  "recipe_version_tags",
  {
    recipeVersionId: uuid("recipe_version_id")
      .notNull()
      .references(() => recipeVersions.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.recipeVersionId, t.tagId] }), index("recipe_version_tags_tag_idx").on(t.tagId)],
);

export const favorites = pgTable(
  "favorites",
  {
    principalId: uuid("principal_id")
      .notNull()
      .references(() => principals.id, { onDelete: "cascade" }),
    recipeId: uuid("recipe_id")
      .notNull()
      .references(() => recipes.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.principalId, t.recipeId] })],
);

// ---------------------------------------------------------------------------
// Import (M2) — URL import batches, one item per input, reviewable drafts (spec §8, §19.3)
// ---------------------------------------------------------------------------

export const importItemStatus = pgEnum("import_item_status", ["queued", "running", "ready", "imported", "duplicate", "failed", "cancelled"]);
export const recipeDraftStatus = pgEnum("recipe_draft_status", ["ready", "committed", "discarded"]);

/** A request to import several inputs. Its status is derived from its items (spec §22.1). */
export const importBatches = pgTable(
  "import_batches",
  {
    id: id(),
    ownerPrincipalId: uuid("owner_principal_id")
      .notNull()
      .references(() => principals.id, { onDelete: "cascade" }),
    /** Curated selection key, or null for pasted URLs. */
    selection: text("selection"),
    requestedCount: integer("requested_count").notNull(),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("import_batches_owner_created_idx").on(t.ownerPrincipalId, t.createdAt)],
);

/** One result per input (spec §19.3). Each item has its own job, so it retries and fails alone. */
export const importItems = pgTable(
  "import_items",
  {
    id: id(),
    batchId: uuid("batch_id")
      .notNull()
      .references(() => importBatches.id, { onDelete: "cascade" }),
    ownerPrincipalId: uuid("owner_principal_id")
      .notNull()
      .references(() => principals.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    inputUrl: text("input_url").notNull(),
    sourceId: uuid("source_id").references(() => recipeSources.id),
    status: importItemStatus("status").notNull().default("queued"),
    errorCode: text("error_code"),
    /** Plain-language reason shown to the user; never a stack trace or a URL with secrets. */
    errorMessage: text("error_message"),
    retryable: boolean("retryable").notNull().default(false),
    draftId: uuid("draft_id").references((): AnyPgColumn => recipeDrafts.id, { onDelete: "set null" }),
    recipeId: uuid("recipe_id").references(() => recipes.id, { onDelete: "set null" }),
    jobId: uuid("job_id").references((): AnyPgColumn => jobs.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("import_items_position_uq").on(t.batchId, t.position),
    index("import_items_owner_idx").on(t.ownerPrincipalId),
  ],
);

/**
 * Extracted recipe waiting for review (spec §8.5). Private to its owner and
 * never searchable. `import_item_id` is unique: a re-run of the same job after
 * a crash finds the draft instead of creating a second one (AC-50).
 */
export const recipeDrafts = pgTable(
  "recipe_drafts",
  {
    id: id(),
    ownerPrincipalId: uuid("owner_principal_id")
      .notNull()
      .references(() => principals.id, { onDelete: "cascade" }),
    importItemId: uuid("import_item_id").references((): AnyPgColumn => importItems.id, { onDelete: "set null" }),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => recipeSources.id),
    canonicalUrl: text("canonical_url").notNull(),
    externalId: text("external_id"),
    author: text("author"),
    imageUrl: text("image_url"),
    /** Original fields as found in the page, plus adapter provenance. */
    extracted: jsonb("extracted").notNull(),
    /** Per-field original value, derivation method and status (spec §8.4). */
    resolutions: jsonb("resolutions").notNull().default(sql`'{}'::jsonb`),
    /** Current editable content (RecipeInput shape). */
    recipe: jsonb("recipe").notNull(),
    notes: jsonb("notes").notNull().default(sql`'[]'::jsonb`),
    /** Hash of the content as extracted (before review): detects unchanged re-imports. */
    sourceContentHash: text("source_content_hash").notNull(),
    existingRecipeId: uuid("existing_recipe_id").references(() => recipes.id, { onDelete: "set null" }),
    committedRecipeId: uuid("committed_recipe_id").references(() => recipes.id, { onDelete: "set null" }),
    status: recipeDraftStatus("status").notNull().default("ready"),
    /**
     * The words heard in a video uploaded during review (TikTok, docs/algoritmi/import.md §7):
     * status, the transcriber's audio id while it exists, the cleaned transcript and what the
     * merge took. Lives and dies with the draft; never copied into the recipe.
     */
    transcription: jsonb("transcription"),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("recipe_drafts_item_uq").on(t.importItemId),
    index("recipe_drafts_owner_idx").on(t.ownerPrincipalId, t.updatedAt),
  ],
);

/**
 * One row per video whose audio was extracted, for the limit of 10 a day per account
 * (docs/algoritmi/import.md §7.4): counted in the database, so a restart does not reset
 * it. Who and when only; the retention job deletes rows after 2 days.
 */
export const videoUploads = pgTable(
  "video_uploads",
  {
    id: id(),
    ownerPrincipalId: uuid("owner_principal_id")
      .notNull()
      .references(() => principals.id, { onDelete: "cascade" }),
    draftId: uuid("draft_id").references(() => recipeDrafts.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("video_uploads_owner_idx").on(t.ownerPrincipalId, t.createdAt)],
);

/**
 * A link kept with its title and image only (docs/algoritmi/import.md §3.3): the last resort of
 * an import, and the answer for sites we do not read. Private to its owner and never a recipe
 * (no ingredients, no steps), so the rest of the site keeps counting on recipes with at least
 * one ingredient. The image is the source's own address, never downloaded. «Scrivila tu» turns
 * it into an own recipe that cites the link, and deletes it. One per link and owner.
 */
export const recipeBookmarks = pgTable(
  "recipe_bookmarks",
  {
    id: id(),
    ownerPrincipalId: uuid("owner_principal_id")
      .notNull()
      .references(() => principals.id, { onDelete: "cascade" }),
    /** The registered source; null for a site that is not in the registry. */
    sourceId: uuid("source_id").references(() => recipeSources.id),
    /** The report row it was saved from; the row goes with its batch (30 days), the bookmark stays. */
    importItemId: uuid("import_item_id").references(() => importItems.id, { onDelete: "set null" }),
    url: text("url").notNull(),
    title: text("title").notNull(),
    imageUrl: text("image_url"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("recipe_bookmarks_owner_url_uq").on(t.ownerPrincipalId, t.url),
    index("recipe_bookmarks_item_idx").on(t.importItemId),
  ],
);

// ---------------------------------------------------------------------------
// Pantry & pricing (M3): spec §10, §11, §12, §19.2, §19.4
// ---------------------------------------------------------------------------

export const lotQuantityState = pgEnum("lot_quantity_state", ["known", "present_unknown", "absent", "check_expiry"]);
/** Where a lot is kept (docs/algoritmi/frigo.md §6.1, A.1). */
export const lotStorage = pgEnum("lot_storage", ["fridge", "freezer", "pantry"]);
/** Who set `expires_on` (frigo.md §6.1, A.1): a person, or a confirmed catalogue suggestion. */
export const lotExpirySource = pgEnum("lot_expiry_source", ["user", "suggested"]);

/**
 * Pantry lot. "Sufficient" is never stored here as an infinite quantity: it is
 * a confirmation of a quote requirement (spec §19.2).
 * No check binds `expires_on` and `expiry_source` (frigo.md A.1, A.7): the previous
 * release writes `expires_on` without `expiry_source`, and a null source reads as `user`.
 */
export const pantryLots = pgTable(
  "pantry_lots",
  {
    id: id(),
    pantryId: uuid("pantry_id")
      .notNull()
      .references(() => pantries.id, { onDelete: "cascade" }),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => ingredients.id),
    productId: uuid("product_id").references((): AnyPgColumn => products.id, { onDelete: "set null" }),
    quantityState: lotQuantityState("quantity_state").notNull(),
    quantity: qty("quantity"),
    unit: unit("unit"),
    storage: lotStorage("storage"),
    openedOn: date("opened_on"),
    expiresOn: date("expires_on"),
    expirySource: lotExpirySource("expiry_source"),
    /** One package, in the lot's unit, for «L'ho aperto» on multipacks (frigo.md §6.2, A.1). */
    packageQuantity: qty("package_quantity"),
    note: text("note"),
    /** The barcode it came in with, in its single form (docs/algoritmi/codice-a-barre.md §8). */
    gtin: text("gtin"),
    /** What its label declares, `{ contains, mayContain, incomplete }` (codice-a-barre.md §4.1). Null: nobody said, which is not «senza». */
    declaredAllergens: jsonb("declared_allergens"),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("pantry_lots_pantry_idx").on(t.pantryId, t.ingredientId),
    check("pantry_lots_gtin", sql`${t.gtin} is null or ${t.gtin} ~ '^([0-9]{8}|[0-9]{13,14})$'`),
    check("pantry_lots_qty_nonneg", sql`${t.quantity} is null or ${t.quantity} >= 0`),
    check(
      "pantry_lots_known_qty",
      sql`(${t.quantityState} = 'known') = (${t.quantity} is not null and ${t.unit} is not null)`,
    ),
    check("pantry_lots_pkg_qty_pos", sql`${t.packageQuantity} is null or ${t.packageQuantity} > 0`),
    check("pantry_lots_note_len", sql`${t.note} is null or char_length(${t.note}) <= 200`),
  ],
);

/**
 * «Da tenere sempre» (docs/algoritmi/frigo.md §5.1, A.1): an ingredient that must never be
 * missing from a pantry, with an optional threshold in the ingredient's base dimension. A
 * setting, not a fact: changing it writes no event. Read by the ingredient it resolves to,
 * like the lots, when the catalogue merges two (alimenti.md §3.6).
 */
export const pantryStaples = pgTable(
  "pantry_staples",
  {
    id: id(),
    pantryId: uuid("pantry_id")
      .notNull()
      .references(() => pantries.id, { onDelete: "cascade" }),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => ingredients.id),
    thresholdQuantity: qty("threshold_quantity"),
    thresholdUnit: unit("threshold_unit"),
    createdByPrincipalId: uuid("created_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("pantry_staples_ingredient_uq").on(t.pantryId, t.ingredientId),
    check("pantry_staples_threshold", sql`(${t.thresholdQuantity} is null) = (${t.thresholdUnit} is null)`),
    check("pantry_staples_threshold_pos", sql`${t.thresholdQuantity} is null or ${t.thresholdQuantity} > 0`),
  ],
);

/**
 * Pantry facts (docs/algoritmi/frigo.md §4). Values are only ever added: a
 * migration never uses a new value in its own SQL, only the code does (A.1).
 */
export const inventoryEventType = pgEnum("inventory_event_type", ["purchase", "consumption", "finished", "correction", "discarded"]);

/**
 * Append-only and idempotent: the operation id is unique for the pantry forever
 * (spec §21.5, AC-34). Who and when are on every row; rows are never updated.
 */
export const inventoryEvents = pgTable(
  "inventory_events",
  {
    id: id(),
    pantryId: uuid("pantry_id")
      .notNull()
      .references(() => pantries.id, { onDelete: "cascade" }),
    type: inventoryEventType("type").notNull(),
    operationId: text("operation_id").notNull(),
    payloadHash: text("payload_hash").notNull(),
    adjustments: jsonb("adjustments").notNull(),
    /** What was really applied (e.g. quantities that could not be subtracted). */
    result: jsonb("result").notNull(),
    createdByPrincipalId: uuid("created_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("inventory_events_operation_uq").on(t.pantryId, t.operationId),
    /** The purchases of one list, in whatever pantry: `list:<listId>:…`, by prefix (spesa.md §8.1). */
    index("inventory_events_operation_idx").on(t.operationId.op("text_pattern_ops")),
  ],
);

/**
 * Ingredient-specific unit conversions with provenance (spec §9.3): piece
 * weights, spoon volumes, densities. 1 from = factor to_unit.
 */
export const unitConversions = pgTable(
  "unit_conversions",
  {
    id: id(),
    ingredientId: uuid("ingredient_id").references(() => ingredients.id, { onDelete: "cascade" }),
    fromUnit: unit("from_unit"),
    fromUnitText: text("from_unit_text"),
    toUnit: unit("to_unit").notNull(),
    factor: qty("factor").notNull(),
    provenance: text("provenance").notNull(),
    status: aliasStatus("status").notNull().default("approved"),
    /** null = any size (alimenti.md §5.2). */
    size: conversionSize("size"),
    createdAt: createdAt(),
  },
  (t) => [
    /**
     * One conversion per unit pair and size (alimenti.md §5.2). The key without the size, kept since
     * step 1 for the rollback, went with step 7, when the eggs got one conversion per size
     * (docs/decisions.md, «Catalogo, passo 1» and «Catalogo, passo 7»).
     */
    unique("unit_conversions_size_uq").on(t.ingredientId, t.fromUnit, t.fromUnitText, t.toUnit, t.size).nullsNotDistinct(),
    check("unit_conversions_factor_pos", sql`${t.factor} > 0`),
    check("unit_conversions_from", sql`(${t.fromUnit} is null) <> (${t.fromUnitText} is null)`),
  ],
);

/**
 * Commercial product (spec §11.3). Net, drained and usable quantities are
 * distinct; a variable-weight package is never a certain amount.
 */
export const products = pgTable(
  "products",
  {
    id: id(),
    providerId: uuid("provider_id").references(() => priceProviders.id),
    externalId: text("external_id"),
    gtin: text("gtin"),
    name: text("name").notNull(),
    brand: text("brand"),
    /** The source says the shop shows no brand. False with a null `brand`: nobody said, so the name alone links nothing (docs/algoritmi/prodotti.md §2.1). */
    noBrand: boolean("no_brand").notNull().default(false),
    packageLabel: text("package_label").notNull(),
    netQuantity: qty("net_quantity"),
    netUnit: unit("net_unit"),
    drainedQuantity: qty("drained_quantity"),
    drainedUnit: unit("drained_unit"),
    usableQuantity: qty("usable_quantity").notNull(),
    usableUnit: unit("usable_unit").notNull(),
    multipackCount: integer("multipack_count"),
    variableWeight: boolean("variable_weight").notNull().default(false),
    incrementQuantity: qty("increment_quantity"),
    attributes: jsonb("attributes").notNull().default(sql`'{}'::jsonb`),
    scope: scope("scope").notNull(),
    ownerPrincipalId: uuid("owner_principal_id").references(() => principals.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("products_owner_idx").on(t.ownerPrincipalId),
    // A barcode finds its products (docs/algoritmi/codice-a-barre.md §3.2).
    index("products_gtin_idx").on(t.gtin).where(sql`${t.gtin} is not null`),
    uniqueIndex("products_provider_external_uq").on(t.providerId, t.externalId).where(sql`${t.externalId} is not null`),
    check("products_private_owner", sql`(${t.scope} = 'public') = (${t.ownerPrincipalId} is null)`),
    check("products_usable_pos", sql`${t.usableQuantity} > 0`),
    check("products_net_pos", sql`${t.netQuantity} is null or ${t.netQuantity} > 0`),
    check("products_increment_pos", sql`${t.incrementQuantity} is null or ${t.incrementQuantity} > 0`),
    check("products_multipack", sql`${t.multipackCount} is null or ${t.multipackCount} >= 2`),
    check("products_name_len", sql`char_length(${t.name}) between 1 and 160`),
  ],
);

export const matchStatus = pgEnum("match_status", ["approved", "candidate", "rejected"]);

/** Ingredient ↔ product. A private choice never changes the public mapping (spec §9.6). */
export const productMatches = pgTable(
  "product_matches",
  {
    id: id(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => ingredients.id, { onDelete: "cascade" }),
    status: matchStatus("status").notNull().default("approved"),
    scope: scope("scope").notNull(),
    ownerPrincipalId: uuid("owner_principal_id").references(() => principals.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    unique("product_matches_uq").on(t.productId, t.ingredientId, t.ownerPrincipalId).nullsNotDistinct(),
    index("product_matches_ingredient_idx").on(t.ingredientId),
    check("product_matches_private_owner", sql`(${t.scope} = 'public') = (${t.ownerPrincipalId} is null)`),
  ],
);

export const availability = pgEnum("availability", ["available", "unavailable", "unknown"]);
export const observedAtPrecision = pgEnum("observed_at_precision", ["instant", "date"]);

/** Append-only price observation in one sales context (spec §11.4). Never updated. */
export const priceObservations = pgTable(
  "price_observations",
  {
    id: id(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    contextId: uuid("context_id")
      .notNull()
      .references(() => salesContexts.id, { onDelete: "cascade" }),
    priceCents: integer("price_cents").notNull(),
    currency: text("currency").notNull().default("EUR"),
    /** Usable quantity of the package when observed (spec §11.4). */
    usableQuantity: qty("usable_quantity").notNull(),
    usableUnit: unit("usable_unit").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    observedAtPrecision: observedAtPrecision("observed_at_precision").notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
    validFrom: timestamp("valid_from", { withTimezone: true }),
    validUntil: timestamp("valid_until", { withTimezone: true }),
    sourceType: dataSourceType("source_type").notNull(),
    sourceUrl: text("source_url"),
    providerId: uuid("provider_id").references(() => priceProviders.id),
    promotion: jsonb("promotion"),
    availability: availability("availability").notNull().default("unknown"),
    /** Manual prices are private to who entered them (spec §11.6). */
    ownerPrincipalId: uuid("owner_principal_id").references(() => principals.id, { onDelete: "cascade" }),
    /** The provider's id of this price: a refresh that runs twice never stores it twice (spec §22.2). */
    externalId: text("external_id"),
    /**
     * Where the number came from, as the provider gave it: adapter version, original
     * price and currency, the provider's location id, kind of proof. Never contributor names.
     */
    provenance: jsonb("provenance"),
    createdAt: createdAt(),
  },
  (t) => [
    index("price_observations_lookup_idx").on(t.contextId, t.productId, t.observedAt),
    uniqueIndex("price_observations_provider_external_uq").on(t.providerId, t.externalId).where(sql`${t.externalId} is not null`),
    check("price_observations_price_nonneg", sql`${t.priceCents} >= 0`),
    check("price_observations_currency", sql`${t.currency} = 'EUR'`),
    check("price_observations_manual_owner", sql`${t.sourceType} <> 'manual' or ${t.ownerPrincipalId} is not null`),
    check("price_observations_usable_pos", sql`${t.usableQuantity} > 0`),
  ],
);

/** Immutable quote snapshot (spec §12.11, §19.4). */
export const quotes = pgTable(
  "quotes",
  {
    id: id(),
    ownerPrincipalId: uuid("owner_principal_id")
      .notNull()
      .references(() => principals.id, { onDelete: "cascade" }),
    requestHash: text("request_hash").notNull(),
    engineVersion: text("engine_version").notNull(),
    salesContextId: uuid("sales_context_id").references(() => salesContexts.id, { onDelete: "set null" }),
    pantryId: uuid("pantry_id").references(() => pantries.id, { onDelete: "set null" }),
    pantryVersion: integer("pantry_version"),
    dataMode: dataSourceType("data_mode").notNull(),
    inputSnapshot: jsonb("input_snapshot").notNull(),
    outputSnapshot: jsonb("output_snapshot").notNull(),
    createdAt: createdAt(),
    recheckAfter: timestamp("recheck_after", { withTimezone: true }).notNull(),
  },
  (t) => [index("quotes_owner_created_idx").on(t.ownerPrincipalId, t.createdAt)],
);

/** Traceability without keeping deleted resources forever (spec §19.4). */
export const quoteLinks = pgTable(
  "quote_links",
  {
    id: id(),
    quoteId: uuid("quote_id")
      .notNull()
      .references(() => quotes.id, { onDelete: "cascade" }),
    recipeVersionId: uuid("recipe_version_id").references(() => recipeVersions.id, { onDelete: "set null" }),
    observationId: uuid("observation_id").references(() => priceObservations.id, { onDelete: "set null" }),
  },
  (t) => [index("quote_links_quote_idx").on(t.quoteId)],
);

// ---------------------------------------------------------------------------
// Decide, shop and cook (M4): spec §15, §16, §19.5
// ---------------------------------------------------------------------------

export const listStatus = pgEnum("list_status", ["active", "archived"]);
export const itemOrigin = pgEnum("item_origin", ["recipe", "manual", "restock"]);
export const itemState = pgEnum("item_state", ["needed", "not_needed"]);
export const cookFeedback = pgEnum("cook_feedback", ["again", "meh", "never"]);

/**
 * Private shopping list (spec §15). Rooms (M5) will add a room owner; the
 * pantry and store of the last computation are references, never copied.
 */
export const shoppingLists = pgTable(
  "shopping_lists",
  {
    id: id(),
    /** Exactly one of owner and house (docs/algoritmi/condivisione.md §3.4). */
    ownerPrincipalId: uuid("owner_principal_id").references(() => principals.id, { onDelete: "cascade" }),
    houseId: uuid("house_id").references((): AnyPgColumn => houses.id, { onDelete: "cascade" }),
    createdByPrincipalId: uuid("created_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    status: listStatus("status").notNull().default("active"),
    salesContextId: uuid("sales_context_id").references(() => salesContexts.id, { onDelete: "set null" }),
    pantryId: uuid("pantry_id").references(() => pantries.id, { onDelete: "set null" }),
    loyaltyEligibility: boolean("loyalty_eligibility").notNull().default(false),
    /** The day of the shopping, for the offers (docs/algoritmi/spesa.md A.5); null, or past: today. */
    shoppingDate: date("shopping_date", { mode: "string" }),
    sourceQuoteId: uuid("source_quote_id").references(() => quotes.id, { onDelete: "set null" }),
    /**
     * Shared list of a room (spec §15.4): owned by the host, readable and tickable
     * by the room's members, never listed among the host's private lists.
     */
    roomId: uuid("room_id").references((): AnyPgColumn => rooms.id, { onDelete: "cascade" }),
    /** Engine data mode of the last computation (demo prices are labelled). */
    dataMode: dataSourceType("data_mode"),
    /** Requirement names fully covered by the pantry at the last computation. */
    coveredByPantry: jsonb("covered_by_pantry").notNull().default(sql`'[]'::jsonb`),
    computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * Why the context of the last computation changed without a recalculation
     * (e.g. "pantry_left_house": its owner left the house whose pantry it used).
     */
    notice: text("notice"),
    /** The calendar it comes from (calendario.md §8, A.1); null for a list made of recipes. */
    calendarId: uuid("calendar_id").references((): AnyPgColumn => calendars.id, { onDelete: "set null" }),
    /** The days chosen, not an interval: adding to an open list sums them (at most 28). */
    planDays: date("plan_days", { mode: "string" }).array().notNull().default(sql`'{}'::date[]`),
    /** Meals of those days left out on purpose. */
    excludedMealIds: uuid("excluded_meal_ids").array().notNull().default(sql`'{}'::uuid[]`),
    /** Meals before the shopping that keep nothing aside in the pantry, by choice (spesa.md §4.4). */
    releasedMealIds: uuid("released_meal_ids").array().notNull().default(sql`'{}'::uuid[]`),
    /** «Non nella spesa» (spesa.md A.2): FreeEntry[] as they were at the last computation. */
    freeEntries: jsonb("free_entries").notNull().default(sql`'[]'::jsonb`),
    /**
     * The list recomputing itself (docs/decisions.md, «La lista si ricalcola da sola»): `stamp` of
     * what it was last computed from, `at` and `change` of the last time it changed by itself.
     * Null: never done, so the first read computes it.
     */
    autoRecalc: jsonb("auto_recalc"),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("shopping_lists_calendar_idx").on(t.calendarId),
    check("shopping_lists_plan_days_max", sql`cardinality(${t.planDays}) <= 28`),
    index("shopping_lists_owner_updated_idx").on(t.ownerPrincipalId, t.updatedAt),
    index("shopping_lists_house_updated_idx").on(t.houseId, t.updatedAt),
    uniqueIndex("shopping_lists_room_uq").on(t.roomId).where(sql`${t.roomId} is not null`),
    check("shopping_lists_name_len", sql`char_length(${t.name}) between 1 and 160`),
    check("shopping_lists_one_owner", sql`num_nonnulls(${t.ownerPrincipalId}, ${t.houseId}) = 1`),
    check("shopping_lists_house_or_room", sql`${t.houseId} is null or ${t.roomId} is null`),
  ],
);

/** Recipes and portions a list was computed from: the base of a recalculation (spec §19.5). */
export const listRecipeSelections = pgTable(
  "list_recipe_selections",
  {
    id: id(),
    listId: uuid("list_id")
      .notNull()
      .references(() => shoppingLists.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    recipeId: uuid("recipe_id").references(() => recipes.id, { onDelete: "set null" }),
    recipeVersionId: uuid("recipe_version_id").references(() => recipeVersions.id, { onDelete: "set null" }),
    /** Snapshot: the list stays readable if the recipe is deleted. */
    title: text("title").notNull(),
    /** QuoteRecipeInput as validated (target yield, alternatives, optionals, roundings). */
    input: jsonb("input").notNull(),
    /**
     * The calendar meal it is for, with its version and people when it was taken (calendario.md
     * A.1). `meal_version` stays when the meal is deleted for good: that is a meal taken away,
     * while a recipe added by hand has none of the three.
     */
    mealId: uuid("meal_id").references((): AnyPgColumn => meals.id, { onDelete: "set null" }),
    mealVersion: integer("meal_version"),
    mealServings: integer("meal_servings"),
    /**
     * True for a recipe added by hand, when this version writes it. Null with no meal, in a list of
     * a calendar: written by a version that doesn't know the calendar, so its meal is to find again.
     */
    byHand: boolean("by_hand"),
  },
  (t) => [uniqueIndex("list_recipe_selections_position_uq").on(t.listId, t.position), index("list_recipe_selections_meal_idx").on(t.mealId)],
);

/** Row with an id independent of its position (spec §19.5). Recipe rows carry the engine snapshot. */
export const shoppingItems = pgTable(
  "shopping_items",
  {
    id: id(),
    listId: uuid("list_id")
      .notNull()
      .references(() => shoppingLists.id, { onDelete: "cascade" }),
    origin: itemOrigin("origin").notNull(),
    /** Aggregation key of recipe rows (engine requirement ids); null for manual and restock rows. */
    itemKey: text("item_key"),
    /** ProposedItem snapshot for recipe rows, and the restock proposal in the same shape. */
    content: jsonb("content"),
    name: text("name").notNull(),
    quantityText: text("quantity_text"),
    /** `ManualItemRecipe`: the recipe a row written by hand is for, by its id and the title it had. Not a reference: the recipe can go, the row stays. */
    forRecipe: jsonb("for_recipe"),
    department: department("department").notNull().default("altro"),
    note: text("note"),
    checked: boolean("checked").notNull().default(false),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    /** «Spuntata da…» and «aggiunta da…»: emptied when the account goes. */
    checkedByPrincipalId: uuid("checked_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    createdByPrincipalId: uuid("created_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    /** Counts ticks only: a tick never moves `version` (docs/algoritmi/condivisione.md §10.1). */
    checkVersion: integer("check_version").notNull().default(0),
    state: itemState("state").notNull().default("needed"),
    topUp: jsonb("top_up"),
    /** Bought, and nobody knows whether it is enough (docs/algoritmi/spesa.md §8.1), until someone looks or the answer is known. */
    toCheck: boolean("to_check").notNull().default(false),
    /** `NeedToCheck`: for how much it was said last, so that it is not said again for the same. */
    checkedFor: jsonb("checked_for"),
    paidCents: integer("paid_cents"),
    /** The product really taken, by its barcode (spec §15.2). Personal lists only. */
    purchasedGtin: text("purchased_gtin"),
    /**
     * «Aggiungi gli acquisti alla dispensa» (docs/algoritmi/frigo.md §4.1, A.1): the row went
     * into a pantry once, with this event, by this person. Like a tick, it never moves `version`.
     * A top-up empties the date, so the row can go in again, and keeps the event: what was bought
     * before is in that pantry.
     */
    addedToPantryAt: timestamp("added_to_pantry_at", { withTimezone: true }),
    addedToPantryEventId: uuid("added_to_pantry_event_id").references((): AnyPgColumn => inventoryEvents.id, { onDelete: "set null" }),
    addedToPantryByPrincipalId: uuid("added_to_pantry_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    /** Restock rows (docs/algoritmi/frigo.md §8.2): why the staple was proposed, as it was then. */
    restock: jsonb("restock"),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("shopping_items_list_idx").on(t.listId),
    uniqueIndex("shopping_items_key_uq").on(t.listId, t.itemKey).where(sql`${t.itemKey} is not null`),
    check("shopping_items_purchased_gtin", sql`${t.purchasedGtin} is null or ${t.purchasedGtin} ~ '^([0-9]{8}|[0-9]{13,14})$'`),
    check("shopping_items_origin_content", sql`(${t.origin} = 'recipe') = (${t.content} is not null and ${t.itemKey} is not null)`),
    check("shopping_items_name_len", sql`char_length(${t.name}) between 1 and 300`),
    check("shopping_items_note_len", sql`${t.note} is null or char_length(${t.note}) <= 500`),
    check("shopping_items_paid_nonneg", sql`${t.paidCents} is null or ${t.paidCents} >= 0`),
  ],
);

/**
 * Immutable recalculation preview (spec §15.3): applying accepts only its id
 * and the expected list version; the applied result is replayed on retry.
 */
export const listRecalculations = pgTable(
  "list_recalculations",
  {
    id: id(),
    listId: uuid("list_id")
      .notNull()
      .references(() => shoppingLists.id, { onDelete: "cascade" }),
    baseListVersion: integer("base_list_version").notNull(),
    pantryVersion: integer("pantry_version"),
    inputSnapshot: jsonb("input_snapshot").notNull(),
    proposedQuoteId: uuid("proposed_quote_id").references(() => quotes.id, { onDelete: "set null" }),
    /** Proposed items, covered names and selections, as computed by the server. */
    proposal: jsonb("proposal").notNull(),
    proposedDiff: jsonb("proposed_diff").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    appliedAt: timestamp("applied_at", { withTimezone: true }),
    appliedResult: jsonb("applied_result"),
    createdAt: createdAt(),
  },
  (t) => [index("list_recalculations_list_idx").on(t.listId)],
);

/**
 * "Ho cucinato" (spec §16.1–16.2). One record per operation id and principal,
 * created in the same transaction as the optional pantry consumption (AC-34, AC-46).
 */
export const cookingRecords = pgTable(
  "cooking_records",
  {
    id: id(),
    ownerPrincipalId: uuid("owner_principal_id")
      .notNull()
      .references(() => principals.id, { onDelete: "cascade" }),
    operationId: text("operation_id").notNull(),
    payloadHash: text("payload_hash").notNull(),
    recipeId: uuid("recipe_id").references(() => recipes.id, { onDelete: "set null" }),
    recipeVersionId: uuid("recipe_version_id").references(() => recipeVersions.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    servings: integer("servings"),
    feedback: cookFeedback("feedback"),
    note: text("note"),
    pantryId: uuid("pantry_id").references(() => pantries.id, { onDelete: "set null" }),
    inventoryEventId: uuid("inventory_event_id").references(() => inventoryEvents.id, { onDelete: "set null" }),
    /** What was asked and what really happened (names, quantities not subtracted). */
    consumption: jsonb("consumption"),
    /** The calendar meal it comes from (calendario.md §9.4); null for the others, and once the meal is gone for good. */
    mealId: uuid("meal_id").references((): AnyPgColumn => meals.id, { onDelete: "set null" }),
    cookedAt: timestamp("cooked_at", { withTimezone: true }).notNull().defaultNow(),
    version: version(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("cooking_records_operation_uq").on(t.ownerPrincipalId, t.operationId),
    index("cooking_records_owner_cooked_idx").on(t.ownerPrincipalId, t.cookedAt),
    index("cooking_records_meal_idx").on(t.mealId),
    check("cooking_records_note_len", sql`${t.note} is null or char_length(${t.note}) <= 2000`),
    check("cooking_records_servings_pos", sql`${t.servings} is null or ${t.servings} > 0`),
  ],
);

/** Cook-mode progress per session and revision (spec §16.1): step and timer end instants. */
export const cookingProgress = pgTable(
  "cooking_progress",
  {
    principalId: uuid("principal_id")
      .notNull()
      .references(() => principals.id, { onDelete: "cascade" }),
    recipeVersionId: uuid("recipe_version_id")
      .notNull()
      .references(() => recipeVersions.id, { onDelete: "cascade" }),
    stepIndex: integer("step_index").notNull().default(0),
    timers: jsonb("timers").notNull().default(sql`'[]'::jsonb`),
    version: version(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.principalId, t.recipeVersionId] }), check("cooking_progress_step_nonneg", sql`${t.stepIndex} >= 0`)],
);

// ---------------------------------------------------------------------------
// Group rooms and the wheel game (M5): spec §14, §19.5
// ---------------------------------------------------------------------------

export const roomMode = pgEnum("room_mode", ["vote", "wheel"]);
/** `expired` is derived from expires_at, never stored (spec §14.4). */
export const roomState = pgEnum("room_state", ["lobby", "voting", "chosen", "closed"]);
export const roomMemberRole = pgEnum("room_member_role", ["host", "member"]);
export const roomMemberState = pgEnum("room_member_state", ["active", "left", "removed"]);
export const roundStatus = pgEnum("round_status", ["voting", "chosen", "invalidated"]);
export const voteValue = pgEnum("vote_value", ["yes", "maybe", "no"]);
export const wheelPickKind = pgEnum("wheel_pick_kind", ["recipe", "text"]);

/** The host is a principal, never derived from an invite (spec §19.5, §23.2). */
export const rooms = pgTable(
  "rooms",
  {
    id: id(),
    hostPrincipalId: uuid("host_principal_id")
      .notNull()
      .references(() => principals.id, { onDelete: "cascade" }),
    name: text("name"),
    mode: roomMode("mode").notNull().default("vote"),
    state: roomState("state").notNull().default("lobby"),
    /** RoomSettings as validated (people, time, store, budget, represented diners). */
    settings: jsonb("settings").notNull(),
    activeRoundId: uuid("active_round_id").references((): AnyPgColumn => rounds.id, { onDelete: "set null" }),
    chosenCandidateId: uuid("chosen_candidate_id").references((): AnyPgColumn => roundCandidates.id, { onDelete: "set null" }),
    /** Why the last round stopped counting (member left, constraint changed...). */
    notice: text("notice"),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (t) => [
    index("rooms_host_idx").on(t.hostPrincipalId),
    index("rooms_expires_idx").on(t.expiresAt),
    check("rooms_name_len", sql`${t.name} is null or char_length(${t.name}) between 1 and 80`),
  ],
);

/** High-entropy invite: only the hash is stored; it lets people in, never administers (spec §23.2). */
export const roomInvites = pgTable(
  "room_invites",
  {
    id: id(),
    roomId: uuid("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    /** null: no limit, as every room link so far (docs/algoritmi/condivisione.md §5.4). */
    maxUses: integer("max_uses"),
    uses: integer("uses").notNull().default(0),
    createdByMemberId: uuid("created_by_member_id").references((): AnyPgColumn => roomMembers.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("room_invites_token_hash_uq").on(t.tokenHash),
    index("room_invites_room_idx").on(t.roomId),
    check("room_invites_uses", sql`${t.uses} >= 0 and (${t.maxUses} is null or ${t.uses} <= ${t.maxUses})`),
  ],
);

/** One membership per principal and room; leaving keeps the row (spec §19.5). */
export const roomMembers = pgTable(
  "room_members",
  {
    id: id(),
    roomId: uuid("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    principalId: uuid("principal_id")
      .notNull()
      .references(() => principals.id, { onDelete: "cascade" }),
    displayName: text("display_name").notNull(),
    role: roomMemberRole("role").notNull(),
    state: roomMemberState("state").notNull().default("active"),
    /** RoomConstraints of this member, private: only an aggregate reaches the host. */
    constraints: jsonb("constraints").notNull().default(sql`'{"diet":null,"excludedIngredientIds":[]}'::jsonb`),
    /**
     * «Usa i miei gusti per i suggerimenti» (docs/algoritmi/consigli.md §6, decision 6): off by
     * default. Only when on, and with an account, the member's feedback, favourites and cooking
     * history weigh in the room's suggestions. Private: nobody else reads it.
     */
    useTaste: boolean("use_taste").notNull().default(false),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
    leftAt: timestamp("left_at", { withTimezone: true }),
    version: version(),
  },
  (t) => [
    uniqueIndex("room_members_room_principal_uq").on(t.roomId, t.principalId),
    index("room_members_principal_idx").on(t.principalId),
    check("room_members_name_len", sql`char_length(${t.displayName}) between 1 and 40`),
  ],
);

/**
 * Pantry items a member explicitly copied into the room (spec §10.6, §19.5
 * room_pantry_snapshots): a copy, never a link to the private pantry.
 */
export const roomSharedItems = pgTable(
  "room_shared_items",
  {
    id: id(),
    roomId: uuid("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    memberId: uuid("member_id")
      .notNull()
      .references(() => roomMembers.id, { onDelete: "cascade" }),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => ingredients.id),
    quantityState: lotQuantityState("quantity_state").notNull(),
    quantity: qty("quantity"),
    unit: unit("unit"),
    createdAt: createdAt(),
  },
  (t) => [index("room_shared_items_room_idx").on(t.roomId), check("room_shared_items_qty", sql`(${t.quantity} is null) = (${t.unit} is null)`)],
);

/** A private revision a member chose to show inside the room (spec §14.6, AC-43). */
export const roomRecipeShares = pgTable(
  "room_recipe_shares",
  {
    id: id(),
    roomId: uuid("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    memberId: uuid("member_id")
      .notNull()
      .references(() => roomMembers.id, { onDelete: "cascade" }),
    recipeId: uuid("recipe_id")
      .notNull()
      .references(() => recipes.id, { onDelete: "cascade" }),
    recipeVersionId: uuid("recipe_version_id")
      .notNull()
      .references(() => recipeVersions.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("room_recipe_shares_version_uq").on(t.roomId, t.recipeVersionId), index("room_recipe_shares_member_idx").on(t.memberId)],
);

/** A round freezes members, constraints, context and candidates (spec §14.4). */
export const rounds = pgTable(
  "rounds",
  {
    id: id(),
    roomId: uuid("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    status: roundStatus("status").notNull().default("voting"),
    /** Settings, aggregated constraints, shared items and rules version at the start. */
    settingsSnapshot: jsonb("settings_snapshot").notNull(),
    invalidatedReason: text("invalidated_reason"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("rounds_room_revision_uq").on(t.roomId, t.revision)],
);

export const roundMembers = pgTable(
  "round_members",
  {
    roundId: uuid("round_id")
      .notNull()
      .references(() => rounds.id, { onDelete: "cascade" }),
    memberId: uuid("member_id")
      .notNull()
      .references(() => roomMembers.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.roundId, t.memberId] })],
);

export const roundCandidates = pgTable(
  "round_candidates",
  {
    id: id(),
    roundId: uuid("round_id")
      .notNull()
      .references(() => rounds.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    recipeId: uuid("recipe_id").references(() => recipes.id, { onDelete: "set null" }),
    recipeVersionId: uuid("recipe_version_id").references(() => recipeVersions.id, { onDelete: "set null" }),
    /** Card snapshot (title, time, image if allowed, compatibility, estimate, input). */
    summary: jsonb("summary").notNull(),
    /** The candidate's current quote; a recheck replaces it (spec §14.6). */
    quoteId: uuid("quote_id").references(() => quotes.id, { onDelete: "set null" }),
  },
  (t) => [uniqueIndex("round_candidates_position_uq").on(t.roundId, t.position)],
);

/** Upsert on (round, member, candidate) with its own version (spec §19.5, §21.4). */
export const votes = pgTable(
  "votes",
  {
    id: id(),
    roundId: uuid("round_id")
      .notNull()
      .references(() => rounds.id, { onDelete: "cascade" }),
    memberId: uuid("member_id")
      .notNull()
      .references(() => roomMembers.id, { onDelete: "cascade" }),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => roundCandidates.id, { onDelete: "cascade" }),
    value: voteValue("value").notNull(),
    version: integer("version").notNull().default(1),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("votes_round_member_candidate_uq").on(t.roundId, t.memberId, t.candidateId)],
);

/** Wheel game: one dish per member (a recipe or free text). */
export const wheelPicks = pgTable(
  "wheel_picks",
  {
    id: id(),
    roomId: uuid("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    memberId: uuid("member_id")
      .notNull()
      .references(() => roomMembers.id, { onDelete: "cascade" }),
    kind: wheelPickKind("kind").notNull(),
    recipeId: uuid("recipe_id").references(() => recipes.id, { onDelete: "cascade" }),
    recipeVersionId: uuid("recipe_version_id").references(() => recipeVersions.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("wheel_picks_room_member_uq").on(t.roomId, t.memberId),
    check("wheel_picks_title_len", sql`char_length(${t.title}) between 1 and 160`),
    check("wheel_picks_kind_recipe", sql`(${t.kind} = 'recipe') = (${t.recipeVersionId} is not null)`),
  ],
);

/**
 * Every spin is drawn once on the server and kept, with the entries it was
 * drawn from: a re-spin is a new row that everybody sees.
 */
export const wheelDraws = pgTable(
  "wheel_draws",
  {
    id: id(),
    roomId: uuid("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    entries: jsonb("entries").notNull(),
    winnerIndex: integer("winner_index").notNull(),
    drawnByMemberId: uuid("drawn_by_member_id").references(() => roomMembers.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("wheel_draws_room_seq_uq").on(t.roomId, t.seq), check("wheel_draws_winner_nonneg", sql`${t.winnerIndex} >= 0`)],
);


// ---------------------------------------------------------------------------
// Houses: people sharing pantries and lists for a long time
// (docs/algoritmi/condivisione.md, issue #43)
// ---------------------------------------------------------------------------

export const houseMemberRole = pgEnum("house_member_role", ["admin", "member"]);
export const houseMemberState = pgEnum("house_member_state", ["active", "left", "removed"]);

/** 1–6 people with an account. The creator has no powers beyond the other admins. */
export const houses = pgTable(
  "houses",
  {
    id: id(),
    name: text("name").notNull(),
    /** HouseSettings as validated (`membersCanInvite`). */
    settings: jsonb("settings").notNull().default(sql`'{"membersCanInvite":false}'::jsonb`),
    createdByPrincipalId: uuid("created_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check("houses_name_len", sql`char_length(${t.name}) between 1 and 60`)],
);

/**
 * One row per person and house; leaving or being removed keeps the row.
 * Coming back reuses it as a newcomer: role member, joined now.
 */
export const houseMembers = pgTable(
  "house_members",
  {
    id: id(),
    houseId: uuid("house_id")
      .notNull()
      .references(() => houses.id, { onDelete: "cascade" }),
    principalId: uuid("principal_id")
      .notNull()
      .references(() => principals.id, { onDelete: "cascade" }),
    displayName: text("display_name").notNull(),
    role: houseMemberRole("role").notNull().default("member"),
    state: houseMemberState("state").notNull().default("active"),
    /** Whose link let this person in («entrato con il link di Giulia»). */
    invitedByMemberId: uuid("invited_by_member_id").references((): AnyPgColumn => houseMembers.id, { onDelete: "set null" }),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
    leftAt: timestamp("left_at", { withTimezone: true }),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    version: version(),
  },
  (t) => [
    uniqueIndex("house_members_house_principal_uq").on(t.houseId, t.principalId),
    index("house_members_principal_state_idx").on(t.principalId, t.state),
    index("house_members_house_state_idx").on(t.houseId, t.state),
    check("house_members_name_len", sql`char_length(${t.displayName}) between 1 and 40`),
  ],
);

/** Same scheme as room invites: only the hash is stored; a link lets people in as members, nothing more. */
export const houseInvites = pgTable(
  "house_invites",
  {
    id: id(),
    houseId: uuid("house_id")
      .notNull()
      .references(() => houses.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    createdByMemberId: uuid("created_by_member_id")
      .notNull()
      .references(() => houseMembers.id, { onDelete: "cascade" }),
    maxUses: integer("max_uses").notNull().default(1),
    uses: integer("uses").notNull().default(0),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("house_invites_token_hash_uq").on(t.tokenHash),
    index("house_invites_house_idx").on(t.houseId),
    check("house_invites_max_uses", sql`${t.maxUses} between 1 and 5`),
    check("house_invites_uses", sql`${t.uses} >= 0 and ${t.uses} <= ${t.maxUses}`),
  ],
);

/**
 * A private recipe shared with a house (condivisione.md §3.4, calendario.md §14 step 2): every
 * version, past and future, readable by the active members and usable in the house calendar,
 * until the share goes. Only the owner shares; leaving the house removes the person's shares
 * (the exit code), deleting the account or the recipe removes them by cascade.
 */
export const houseRecipeShares = pgTable(
  "house_recipe_shares",
  {
    houseId: uuid("house_id")
      .notNull()
      .references(() => houses.id, { onDelete: "cascade" }),
    recipeId: uuid("recipe_id")
      .notNull()
      .references(() => recipes.id, { onDelete: "cascade" }),
    sharedByMemberId: uuid("shared_by_member_id")
      .notNull()
      .references(() => houseMembers.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.houseId, t.recipeId] }), index("house_recipe_shares_recipe_idx").on(t.recipeId), index("house_recipe_shares_member_idx").on(t.sharedByMemberId)],
);

// ---------------------------------------------------------------------------
// Jobs, idempotency and audit (spec §19.6)
// ---------------------------------------------------------------------------

export const jobStatus = pgEnum("job_status", ["queued", "running", "succeeded", "failed", "cancelled"]);

export const jobs = pgTable(
  "jobs",
  {
    id: id(),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull().default(sql`'{}'::jsonb`),
    status: jobStatus("status").notNull().default("queued"),
    runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    dedupeKey: text("dedupe_key"),
    lastError: text("last_error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("jobs_status_run_at_idx").on(t.status, t.runAt),
    index("jobs_dedupe_idx").on(t.dedupeKey),
    uniqueIndex("jobs_dedupe_active_uq")
      .on(t.dedupeKey)
      .where(sql`${t.dedupeKey} is not null and ${t.status} in ('queued', 'running')`),
  ],
);

/**
 * Reviewed link between a provider's product code (EAN/GTIN) and a catalog
 * ingredient (spec §9.6). Refreshes only fetch prices for approved codes and
 * never guess a match: a "candidate" row is ignored until someone approves it.
 * The usable quantity is the reviewed one, not the provider's free-text quantity.
 */
export const providerProductMappings = pgTable(
  "provider_product_mappings",
  {
    id: id(),
    providerId: uuid("provider_id")
      .notNull()
      .references(() => priceProviders.id, { onDelete: "cascade" }),
    gtin: text("gtin").notNull(),
    /**
     * The provider's own product code, when it fetches by that and not by the
     * barcode (Esselunga's 6-digit code). Null: the provider fetches by `gtin`.
     */
    externalCode: text("external_code"),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => ingredients.id, { onDelete: "cascade" }),
    status: matchStatus("status").notNull().default("candidate"),
    name: text("name").notNull(),
    brand: text("brand"),
    packageLabel: text("package_label").notNull(),
    usableQuantity: qty("usable_quantity").notNull(),
    usableUnit: unit("usable_unit").notNull(),
    variableWeight: boolean("variable_weight").notNull().default(false),
    /** Who reviewed it and why (free text, no personal data). */
    reviewNote: text("review_note"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("provider_product_mappings_uq").on(t.providerId, t.gtin),
    uniqueIndex("provider_product_mappings_code_uq").on(t.providerId, t.externalCode).where(sql`${t.externalCode} is not null`),
    check("provider_product_mappings_code", sql`${t.externalCode} is null or ${t.externalCode} ~ '^[0-9A-Za-z_-]{1,32}$'`),
    check("provider_product_mappings_gtin", sql`${t.gtin} ~ '^[0-9]{8,14}$'`),
    check("provider_product_mappings_usable_pos", sql`${t.usableQuantity} > 0`),
  ],
);

export const idempotencyRecords = pgTable(
  "idempotency_records",
  {
    principalId: uuid("principal_id")
      .notNull()
      .references(() => principals.id, { onDelete: "cascade" }),
    operation: text("operation").notNull(),
    key: text("key").notNull(),
    payloadHash: text("payload_hash").notNull(),
    statusCode: integer("status_code"),
    response: jsonb("response"),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.principalId, t.operation, t.key] }), index("idempotency_records_expires_idx").on(t.expiresAt)],
);

export const auditEvents = pgTable(
  "audit_events",
  {
    id: id(),
    actorPrincipalId: uuid("actor_principal_id").references(() => principals.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    resourceType: text("resource_type").notNull(),
    resourceId: text("resource_id"),
    diff: jsonb("diff"),
    createdAt: createdAt(),
  },
  (t) => [index("audit_events_resource_idx").on(t.resourceType, t.resourceId)],
);

// ---------------------------------------------------------------------------
// Accounts (R2 FR-24, spec §17.1) — external identities linked to a principal
// ---------------------------------------------------------------------------

/**
 * An identity from the OIDC provider (PocketID, provider "pocketid"). The subject is the
 * provider's stable user id; the email (only if verified, else null) is kept only to
 * show "Accesso come …" and to apply AUTH_ALLOWED_EMAILS (spec §23.7: minimization).
 */
export const authIdentities = pgTable(
  "auth_identities",
  {
    id: id(),
    principalId: uuid("principal_id")
      .notNull()
      .references(() => principals.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    subject: text("subject").notNull(),
    email: text("email"),
    createdAt: createdAt(),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("auth_identities_provider_subject_uq").on(t.provider, t.subject),
    uniqueIndex("auth_identities_principal_provider_uq").on(t.principalId, t.provider),
  ],
);

/**
 * A person's own key for an AI provider (docs/algoritmi/chiavi-ai.md §2), encrypted with
 * AES-256-GCM under a key derived from AI_KEYS_SECRET, which is never in the database. The
 * account and the provider are authenticated too: a row copied to someone else does not open.
 */
export const aiProviderKeys = pgTable(
  "ai_provider_keys",
  {
    id: id(),
    principalId: uuid("principal_id")
      .notNull()
      .references(() => principals.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    /** Base64, like `iv` (12 random bytes, new at every write) and `authTag`. */
    ciphertext: text("ciphertext").notNull(),
    iv: text("iv").notNull(),
    authTag: text("auth_tag").notNull(),
    /** Which derivation of the secret encrypted it. */
    keyVersion: integer("key_version").notNull(),
    /** The last 4 characters, the only part ever shown. */
    last4: text("last4").notNull(),
    /** ok | refused (by the provider, after it was saved). */
    status: text("status").notNull().default("ok"),
    savedAt: timestamp("saved_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("ai_provider_keys_principal_provider_uq").on(t.principalId, t.provider),
    check("ai_provider_keys_status_check", sql`${t.status} in ('ok', 'refused')`),
  ],
);

/**
 * One sign-in in progress (OIDC state, nonce and PKCE verifier), bound to the
 * browser that started it through a random cookie whose hash is the key.
 * Single use, valid for 10 minutes, never linked to a principal.
 */
export const authLoginAttempts = pgTable(
  "auth_login_attempts",
  {
    browserTokenHash: text("browser_token_hash").primaryKey(),
    provider: text("provider").notNull(),
    state: text("state").notNull(),
    nonce: text("nonce").notNull(),
    codeVerifier: text("code_verifier").notNull(),
    returnTo: text("return_to").notNull().default("/impostazioni"),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("auth_login_attempts_expires_idx").on(t.expiresAt)],
);

// ---------------------------------------------------------------------------
// Calendar: the meals of the coming days (docs/algoritmi/calendario.md, issue #29)
// ---------------------------------------------------------------------------

/** The five places of a day, in this order (calendario.md §3.2). New types: no ALTER TYPE … ADD VALUE later. */
export const mealSlot = pgEnum("meal_slot", ["breakfast", "lunch", "snack", "dinner", "dessert"]);
/**
 * `leftovers` arrives with step 9. `undecided` (calendario-proposte.md A.1) was added with ADD VALUE:
 * a constraint made in the same migration compares `kind::text`, because Postgres refuses a new
 * enum value used in the transaction that adds it.
 */
export const mealKind = pgEnum("meal_kind", ["recipe", "free", "leftovers", "undecided"]);
export const mealOptionKind = pgEnum("meal_option_kind", ["recipe", "free"]);
export const mealOptionStatus = pgEnum("meal_option_status", ["open", "chosen", "discarded", "withdrawn"]);
/** When the options of a house meal are decided by themselves (calendario-proposte.md §5.5). */
export const mealVoteCloseRule = pgEnum("meal_vote_close_rule", ["evening_before", "morning_of", "manual"]);
export const mealDecidedHow = pgEnum("meal_decided_how", ["chosen", "vote", "wheel", "deadline", "deadline_wheel"]);

/**
 * One calendar per person with an account and one per house, never both owners
 * (calendario.md §3.1, A.1). They are born with the account and with the house: the
 * migration's triggers insert them, so no read ever writes and no code path can forget.
 */
export const calendars = pgTable(
  "calendars",
  {
    id: id(),
    ownerPrincipalId: uuid("owner_principal_id").references(() => principals.id, { onDelete: "cascade" }),
    houseId: uuid("house_id").references(() => houses.id, { onDelete: "cascade" }),
    /** CalendarSettings as validated (`pinnedSlots`, `weekdayMaxMinutes`). */
    settings: jsonb("settings").notNull().default(sql`'{"pinnedSlots":[],"weekdayMaxMinutes":null}'::jsonb`),
    /**
     * The pantry «Ho cucinato» takes from (calendario.md §9.2); null: the only one there is, if one. The
     * code checks it: a house calendar holds a pantry of that house, a personal one also of one's houses.
     */
    pantryId: uuid("pantry_id").references((): AnyPgColumn => pantries.id, { onDelete: "set null" }),
    /** `pantry_left_house`: the pantry it used was of a house one left; cleared by choosing another. */
    notice: text("notice"),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("calendars_pantry_idx").on(t.pantryId),
    uniqueIndex("calendars_owner_uq").on(t.ownerPrincipalId).where(sql`${t.ownerPrincipalId} is not null`),
    uniqueIndex("calendars_house_uq").on(t.houseId).where(sql`${t.houseId} is not null`),
    check("calendars_one_owner", sql`num_nonnulls(${t.ownerPrincipalId}, ${t.houseId}) = 1`),
  ],
);

/**
 * «Regole dei pasti» (calendario.md §14 step 10): in this place, every day or one day of the week,
 * only recipes that are at least one of `foods` are proposed. One rule per place and day.
 */
export const calendarRules = pgTable(
  "calendar_rules",
  {
    id: id(),
    calendarId: uuid("calendar_id")
      .notNull()
      .references(() => calendars.id, { onDelete: "cascade" }),
    slot: mealSlot("slot").notNull(),
    /** 0 Monday … 6 Sunday; null: every day. */
    weekday: smallint("weekday"),
    /** `RuleFood` of the contracts: recipe categories and `pesce`. */
    foods: text("foods").array().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("calendar_rules_place_uq").on(t.calendarId, t.slot, t.weekday).nullsNotDistinct(),
    check("calendar_rules_weekday", sql`${t.weekday} between 0 and 6`),
    check("calendar_rules_foods", sql`cardinality(${t.foods}) > 0`),
  ],
);

/**
 * A thing put in a place of a day (calendario.md §3.3, A.1): a recipe with its people,
 * or a short free text. At most three live meals per place, counted by the code under
 * the calendar's lock, because meals deleted with «Annulla» still hold their row.
 */
export const meals = pgTable(
  "meals",
  {
    id: id(),
    calendarId: uuid("calendar_id")
      .notNull()
      .references(() => calendars.id, { onDelete: "cascade" }),
    /** The day in Rome, without a time. */
    date: date("date", { mode: "string" }).notNull(),
    slot: mealSlot("slot").notNull(),
    /** 0–2, the order inside the place. */
    position: integer("position").notNull(),
    kind: mealKind("kind").notNull(),
    recipeId: uuid("recipe_id").references(() => recipes.id, { onDelete: "set null" }),
    /** The recipe's title when it was put here, or the free text. */
    title: text("title").notNull(),
    servings: integer("servings"),
    servingsFollowTable: boolean("servings_follow_table").notNull().default(false),
    note: text("note"),
    createdByPrincipalId: uuid("created_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    updatedByPrincipalId: uuid("updated_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    /** «Elimina» with «Annulla»: restorable for 10 minutes, removed by the nightly cleanup after 24 hours. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedByPrincipalId: uuid("deleted_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    /** How many rounds of options this meal had; the current one while it is `undecided`. 0: never. */
    voteRound: smallint("vote_round").notNull().default(0),
    /** The last decision, cleared when the recipe or the text is changed by hand; each round keeps its own. */
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decidedByPrincipalId: uuid("decided_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    decidedHow: mealDecidedHow("decided_how"),
    /** `version` right after the decision: «Annulla» only while it is still that one. */
    decidedVersion: integer("decided_version"),
    /**
     * «Ho cucinato» (calendario.md §9.1): when, by whom and which version, kept whatever happens to their
     * history. These two foreign keys, `cooking_records.meal_id` and `calendars.pantry_id` are DEFERRABLE
     * INITIALLY DEFERRED in the database, like those of `meal_options`: deleting an account or a house can
     * empty two of a row's columns in one transaction, and Postgres would check the row in between.
     */
    cookedAt: timestamp("cooked_at", { withTimezone: true }),
    cookedByPrincipalId: uuid("cooked_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    cookedRecipeVersionId: uuid("cooked_recipe_version_id").references(() => recipeVersions.id, { onDelete: "set null" }),
    /** +1 at every «Ho cucinato», never back: it names the pantry event, `meal:<id>:<n>` (A.4). */
    cookCount: integer("cook_count").notNull().default(0),
    /**
     * The people «Ho cucinato» was for, leftovers included, fixed when it was said: leftovers written on a
     * meal already cooked don't make it cook more (§5). Read only while `cooked_at` is there; null when the
     * version of before marked it, and then it is the sum of now.
     */
    cookedServings: integer("cooked_servings"),
    /** «No» to «L'hai cucinato?» (§9.3); never together with `cooked_at`. */
    skippedAt: timestamp("skipped_at", { withTimezone: true }),
    /**
     * The meal some leftovers come from (§5), in the same calendar. Read only on `kind = 'leftovers'`: the
     * version of before can turn one into a recipe and leave it behind, so there is no CHECK. Null once the
     * origin is deleted for good. DEFERRABLE INITIALLY DEFERRED in the database, like those above.
     */
    leftoversOfMealId: uuid("leftovers_of_meal_id").references((): AnyPgColumn => meals.id, { onDelete: "set null" }),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("meals_calendar_date_idx").on(t.calendarId, t.date).where(sql`${t.deletedAt} is null`),
    index("meals_deleted_idx").on(t.deletedAt),
    index("meals_date_idx").on(t.date),
    index("meals_created_by_idx").on(t.createdByPrincipalId),
    index("meals_recipe_idx").on(t.recipeId),
    check("meals_title_len", sql`char_length(${t.title}) between 1 and 200`),
    check("meals_free_shape", sql`${t.kind} <> 'free' or (char_length(${t.title}) <= 80 and ${t.servings} is null and ${t.recipeId} is null)`),
    check("meals_servings_known", sql`${t.kind} not in ('recipe', 'leftovers') or ${t.servings} is not null`),
    check("meals_servings_range", sql`${t.servings} is null or ${t.servings} between 1 and 50`),
    check("meals_leftovers_no_recipe", sql`${t.kind} <> 'leftovers' or ${t.recipeId} is null`),
    check("meals_position_range", sql`${t.position} between 0 and 2`),
    check("meals_note_len", sql`${t.note} is null or char_length(${t.note}) <= 200`),
    index("meals_decided_by_idx").on(t.decidedByPrincipalId),
    check("meals_undecided_shape", sql`${t.kind}::text <> 'undecided' or (${t.recipeId} is null and ${t.title} = 'Da decidere' and ${t.decidedAt} is null)`),
    check("meals_decided_together", sql`num_nonnulls(${t.decidedAt}, ${t.decidedHow}, ${t.decidedVersion}) in (0, 3)`),
    check("meals_vote_round_range", sql`${t.voteRound} between 0 and 10`),
    index("meals_cooked_by_idx").on(t.cookedByPrincipalId),
    index("meals_cooked_version_idx").on(t.cookedRecipeVersionId),
    check("meals_cooked_or_skipped", sql`num_nonnulls(${t.cookedAt}, ${t.skippedAt}) <= 1`),
    index("meals_leftovers_of_idx").on(t.leftoversOfMealId),
    check("meals_cooked_servings_range", sql`${t.cookedServings} is null or ${t.cookedServings} >= 1`),
    check("meals_cook_count_range", sql`${t.cookCount} >= 0`),
    check("meals_cooked_not_undecided", sql`${t.cookedAt} is null or ${t.kind}::text <> 'undecided'`),
  ],
);

/**
 * A round of options on a meal (calendario-proposte.md §3.3, A.1): opened when the meal becomes
 * `undecided`, closed by a decision. Each keeps how, when and by whom it was decided even when a
 * later round opens. `decision_snapshot` is what «Annulla» puts back (`{ servings, servingsFollowTable }`),
 * without names or dietary needs.
 *
 * Three foreign keys, `meal_option_rounds_meal_id_meals_id_fk`, `meal_options_meal_id_meals_id_fk`
 * and `meal_options_round_fk`, are DEFERRABLE INITIALLY DEFERRED in the database. Drizzle can't say
 * it, so it is written by hand in the migration: put it back if that SQL is generated again.
 * A row can name the same person twice (opened and decided, proposed and withdrawn). Deleting that
 * account sets both to null, and Postgres checks every key of a row it updates twice in one
 * transaction: checked at once, the meal was already gone and the deletion failed with 23503.
 */
export const mealOptionRounds = pgTable(
  "meal_option_rounds",
  {
    mealId: uuid("meal_id")
      .notNull()
      .references(() => meals.id, { onDelete: "cascade" }),
    round: smallint("round").notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
    openedByPrincipalId: uuid("opened_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    decidedHow: mealDecidedHow("decided_how"),
    decidedByPrincipalId: uuid("decided_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    /** An option of this same round, checked by the code under the calendar's lock. */
    chosenOptionId: uuid("chosen_option_id").references((): AnyPgColumn => mealOptions.id, { onDelete: "set null" }),
    decisionSnapshot: jsonb("decision_snapshot"),
    /** The last time a decision of this round was taken back. */
    undoneAt: timestamp("undone_at", { withTimezone: true }),
    /**
     * The deadline of a house round (step 4b); null in one's own calendar and for the rounds of
     * before, which are decided by hand. It is on the round, not on the meal, and a decision leaves it
     * here: so the version of before decides and takes back such a meal without knowing it (A.9).
     */
    closeRule: mealVoteCloseRule("close_rule"),
    /** The moment `close_rule` means for the meal's day, in Rome; null by hand. */
    closesAt: timestamp("closes_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.mealId, t.round] }),
    index("meal_option_rounds_opened_by_idx").on(t.openedByPrincipalId),
    index("meal_option_rounds_decided_by_idx").on(t.decidedByPrincipalId),
    index("meal_option_rounds_chosen_idx").on(t.chosenOptionId),
    index("meal_option_rounds_closes_idx").on(t.closesAt).where(sql`${t.closedAt} is null and ${t.closesAt} is not null`),
    check("meal_option_rounds_deadline", sql`(${t.closesAt} is null) = (${t.closeRule} is null or ${t.closeRule} = 'manual')`),
    check("meal_option_rounds_range", sql`${t.round} between 1 and 10`),
    check("meal_option_rounds_closed", sql`num_nonnulls(${t.closedAt}, ${t.decidedHow}, ${t.decisionSnapshot}) in (0, 3)`),
  ],
);

/**
 * The options of a meal to be decided (calendario-proposte.md §3.2, A.1): a recipe or a free text,
 * signed by who proposed it. The ones that lose stay on the meal as `discarded` and never open
 * again by themselves; «Riproponi» makes a new row (`from_option_id`). The limits (6 open, 4 per
 * person in a house) are counted by the code under the calendar's lock.
 */
export const mealOptions = pgTable(
  "meal_options",
  {
    id: id(),
    mealId: uuid("meal_id")
      .notNull()
      .references(() => meals.id, { onDelete: "cascade" }),
    round: smallint("round").notNull(),
    /** The order of proposal in the round. */
    position: smallint("position").notNull(),
    kind: mealOptionKind("kind").notNull(),
    recipeId: uuid("recipe_id").references(() => recipes.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    /** `r:<recipeId>` or `t:<normalized text>` (`recipeOptionKey`, `textOptionKey` in @boh/domain). */
    dedupeKey: text("dedupe_key").notNull(),
    wasMeal: boolean("was_meal").notNull().default(false),
    proposedByPrincipalId: uuid("proposed_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    fromOptionId: uuid("from_option_id").references((): AnyPgColumn => mealOptions.id, { onDelete: "set null" }),
    status: mealOptionStatus("status").notNull().default("open"),
    withdrawnByPrincipalId: uuid("withdrawn_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    /** Set when it is withdrawn, if someone else had voted for it (step 4b); never recomputed later. */
    keepInHistory: boolean("keep_in_history").notNull().default(false),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ name: "meal_options_round_fk", columns: [t.mealId, t.round], foreignColumns: [mealOptionRounds.mealId, mealOptionRounds.round] }).onDelete("cascade"),
    index("meal_options_meal_idx").on(t.mealId, t.round, t.position),
    uniqueIndex("meal_options_open_uq").on(t.mealId, t.dedupeKey).where(sql`${t.status} = 'open'`),
    uniqueIndex("meal_options_was_meal_uq").on(t.mealId, t.round).where(sql`${t.wasMeal}`),
    index("meal_options_proposed_by_idx").on(t.proposedByPrincipalId),
    index("meal_options_withdrawn_by_idx").on(t.withdrawnByPrincipalId),
    index("meal_options_recipe_idx").on(t.recipeId),
    index("meal_options_from_idx").on(t.fromOptionId),
    index("meal_options_withdrawn_idx").on(t.closedAt).where(sql`${t.status} = 'withdrawn'`),
    check("meal_options_title_len", sql`char_length(${t.title}) between 1 and case when ${t.kind} = 'free' then 80 else 200 end`),
    check("meal_options_free_shape", sql`${t.kind} <> 'free' or ${t.recipeId} is null`),
    check("meal_options_closed", sql`(${t.status} = 'open') = (${t.closedAt} is null)`),
    check("meal_options_withdrawn_by", sql`${t.withdrawnByPrincipalId} is null or ${t.status} = 'withdrawn'`),
  ],
);

/**
 * «Mi va» (calendario-proposte.md §5, A.1): the row is the vote, of a member of the house on an
 * option. Leaving the house keeps it (it stops counting); deleting the account deletes the member
 * and so the vote. Which votes count is never stored: it follows who is at the table.
 */
export const mealOptionVotes = pgTable(
  "meal_option_votes",
  {
    optionId: uuid("option_id")
      .notNull()
      .references(() => mealOptions.id, { onDelete: "cascade" }),
    houseMemberId: uuid("house_member_id")
      .notNull()
      .references(() => houseMembers.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.optionId, t.houseMemberId] }), index("meal_option_votes_member_idx").on(t.houseMemberId)],
);

/**
 * The spins of the wheel for a meal (calendario-proposte.md §6, A.1): drawn once by the server and
 * kept with their slices, `[{ optionId, kind, title, recipeId }]` clockwise and without names. A spin
 * decides the meal in its own transaction; taking that decision back leaves the row, `undone_at`.
 */
export const mealWheelDraws = pgTable(
  "meal_wheel_draws",
  {
    id: id(),
    mealId: uuid("meal_id")
      .notNull()
      .references(() => meals.id, { onDelete: "cascade" }),
    round: smallint("round").notNull(),
    /** 1, 2… in the meal: also how many spins there have been. */
    seq: integer("seq").notNull(),
    scope: text("scope").notNull(),
    entries: jsonb("entries").notNull(),
    winnerIndex: smallint("winner_index").notNull(),
    /** Spun by the deadline. */
    automatic: boolean("automatic").notNull().default(false),
    /** null when automatic, or when the account is gone. */
    drawnByPrincipalId: uuid("drawn_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("meal_wheel_draws_seq_uq").on(t.mealId, t.seq),
    index("meal_wheel_draws_drawn_by_idx").on(t.drawnByPrincipalId),
    check("meal_wheel_draws_scope", sql`${t.scope} in ('tied', 'all')`),
    check("meal_wheel_draws_entries", sql`jsonb_typeof(${t.entries}) = 'array' and jsonb_array_length(${t.entries}) between 2 and 6`),
    check("meal_wheel_draws_winner", sql`${t.winnerIndex} >= 0 and ${t.winnerIndex} < jsonb_array_length(${t.entries})`),
    check("meal_wheel_draws_automatic", sql`not ${t.automatic} or ${t.drawnByPrincipalId} is null`),
  ],
);

/** What a comment is (calendario.md A.1): written by someone, or a line of the system on a move, a new recipe or a vote. */
export const mealCommentKind = pgEnum("meal_comment_kind", [
  "text",
  "moved",
  "recipe_changed",
  "vote_opened",
  "meal_undecided",
  "option_added",
  "decided",
  "vote_unresolved",
  "decision_undone",
]);

/**
 * Comments on the meals of a house calendar (calendario.md §7, A.1). Two member columns because
 * one key can't both cascade the messages and leave the lines of the system nameless: deleting
 * the account deletes its comments (§7.5, an exception to condivisione.md decision 8), while
 * «Giulia ha spostato il pasto» stays, without a name. Leaving the house deletes nothing.
 */
export const mealComments = pgTable(
  "meal_comments",
  {
    id: id(),
    mealId: uuid("meal_id")
      .notNull()
      .references(() => meals.id, { onDelete: "cascade" }),
    /** Only for `text`: who wrote it. */
    authorMemberId: uuid("author_member_id").references(() => houseMembers.id, { onDelete: "cascade" }),
    authorPrincipalId: uuid("author_principal_id").references(() => principals.id, { onDelete: "cascade" }),
    /** Only for the lines of the system: who moved the meal or changed its recipe. */
    actorMemberId: uuid("actor_member_id").references(() => houseMembers.id, { onDelete: "set null" }),
    kind: mealCommentKind("kind").notNull(),
    /** 1–500 for `text`; NULL for the lines of the system, and 24 hours after a comment was taken away. */
    body: text("body"),
    /** `moved`: `{ from: {date, slot}, to: {date, slot}, tableReset }`; `recipe_changed`: `{ previousTitle }`; the others: `MealVoteEvent` without `kind`. */
    payload: jsonb("payload"),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    /** Deleted by who wrote it: «Annulla» for 24 hours, then the nightly cleanup deletes the row. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /** Taken away by who manages the house: «Commento tolto da Bianca» stays. */
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedByMemberId: uuid("removed_by_member_id").references(() => houseMembers.id, { onDelete: "set null" }),
    version: version(),
    createdAt: createdAt(),
  },
  (t) => [
    index("meal_comments_meal_created_idx").on(t.mealId, t.createdAt),
    index("meal_comments_author_idx").on(t.authorMemberId),
    index("meal_comments_principal_idx").on(t.authorPrincipalId),
    index("meal_comments_actor_idx").on(t.actorMemberId),
    index("meal_comments_removed_by_idx").on(t.removedByMemberId),
    index("meal_comments_deleted_idx").on(t.deletedAt),
    index("meal_comments_removed_idx").on(t.removedAt),
    check(
      "meal_comments_text_shape",
      sql`${t.kind} <> 'text' or (num_nonnulls(${t.authorMemberId}, ${t.authorPrincipalId}) = 1 and ${t.actorMemberId} is null and (${t.body} is not null or ${t.removedAt} is not null))`,
    ),
    check("meal_comments_system_shape", sql`${t.kind} = 'text' or (${t.authorMemberId} is null and ${t.authorPrincipalId} is null and ${t.body} is null)`),
    check("meal_comments_body_len", sql`${t.body} is null or char_length(${t.body}) between 1 and 500`),
  ],
);

/** When each member last opened the comments of a meal (§7.6): only theirs, nobody sees «letto da». */
export const mealCommentReads = pgTable(
  "meal_comment_reads",
  {
    mealId: uuid("meal_id")
      .notNull()
      .references(() => meals.id, { onDelete: "cascade" }),
    houseMemberId: uuid("house_member_id")
      .references(() => houseMembers.id, { onDelete: "cascade" }),
    principalId: uuid("principal_id").references(() => principals.id, { onDelete: "cascade" }),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("meal_comment_reads_member_uq").on(t.mealId, t.houseMemberId),
    uniqueIndex("meal_comment_reads_principal_uq").on(t.mealId, t.principalId),
    check("meal_comment_reads_reader", sql`num_nonnulls(${t.houseMemberId}, ${t.principalId}) = 1`),
    index("meal_comment_reads_member_idx").on(t.houseMemberId),
  ],
);

/**
 * «Non ci sono» (calendario.md §6, A.1, step 3): a member of the house who is not at the
 * table of one meal. At the table = the members in the house that day (joined by then, not
 * gone before) minus these rows. A value, not a toggle: one row per meal and member, written
 * by anyone in the house, never touching the meal's version. A new day for the meal empties
 * them (§4.4); deleting the account removes the member row and these with it.
 */
export const mealAbsences = pgTable(
  "meal_absences",
  {
    mealId: uuid("meal_id")
      .notNull()
      .references(() => meals.id, { onDelete: "cascade" }),
    houseMemberId: uuid("house_member_id")
      .notNull()
      .references(() => houseMembers.id, { onDelete: "cascade" }),
    setByPrincipalId: uuid("set_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.mealId, t.houseMemberId] }), index("meal_absences_member_idx").on(t.houseMemberId)],
);

/**
 * Guests at the table of a house meal (condivisione.md §7.3, calendario.md A.1): an optional
 * name and needs from the list of #24 (`GuestNeeds`: allergens and catalogue ingredients),
 * seen only by who wrote them. The nightly cleanup empties `needs` 7 days after the meal,
 * and at once when the writer's account is gone; «Luca (ospite)» stays.
 */
export const mealGuests = pgTable(
  "meal_guests",
  {
    id: id(),
    mealId: uuid("meal_id")
      .notNull()
      .references(() => meals.id, { onDelete: "cascade" }),
    name: text("name"),
    needs: jsonb("needs"),
    writtenByPrincipalId: uuid("written_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    needsClearedAt: timestamp("needs_cleared_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("meal_guests_meal_idx").on(t.mealId),
    index("meal_guests_written_by_idx").on(t.writtenByPrincipalId),
    check("meal_guests_name_len", sql`${t.name} is null or char_length(${t.name}) between 1 and 40`),
  ],
);

// ---------------------------------------------------------------------------
// Barcodes (docs/algoritmi/codice-a-barre.md). `gtin` is always the single form `parseBarcode` gives.
// ---------------------------------------------------------------------------

export const barcodeOutcome = pgEnum("barcode_outcome", ["found", "not_found"]);

/**
 * What Open Food Facts said about a code, «non ce l'ho» included. Kept apart from our own data
 * (ODbL): no other table points here, it is read by code only, and never says who asked.
 */
export const offProducts = pgTable(
  "off_products",
  {
    gtin: text("gtin").primaryKey(),
    outcome: barcodeOutcome("outcome").notNull(),
    name: text("name"),
    brand: text("brand"),
    quantityLabel: text("quantity_label"),
    /** Null when their quantity can't be read for sure: never guessed from the label. */
    netQuantity: qty("net_quantity"),
    netUnit: unit("net_unit"),
    /**
     * Their tags as they are: an empty list means nobody wrote any, never «senza». Allergens and
     * traces stay also when `not_found` (a page without a name): they still stop a wrong food.
     */
    categories: text("categories").array().notNull().default(sql`'{}'::text[]`),
    allergens: text("allergens").array().notNull().default(sql`'{}'::text[]`),
    traces: text("traces").array().notNull().default(sql`'{}'::text[]`),
    lang: text("lang"),
    sourceModifiedAt: timestamp("source_modified_at", { withTimezone: true }),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    check("off_products_gtin", sql`${t.gtin} ~ '^([0-9]{8}|[0-9]{13,14})$'`),
    check("off_products_name", sql`(${t.outcome} = 'found') = (${t.name} is not null)`),
    check("off_products_net", sql`(${t.netQuantity} is null) = (${t.netUnit} is null) and (${t.netQuantity} is null or ${t.netQuantity} > 0)`),
  ],
);

/**
 * Which food a barcode is. Private: what one person chose, with the names they typed for a code
 * nobody knew; nobody else ever reads it. Public: the link an operator reviewed. It never touches
 * `product_matches`, so it never changes a quote.
 */
export const barcodeFoods = pgTable(
  "barcode_foods",
  {
    id: id(),
    scope: scope("scope").notNull(),
    ownerPrincipalId: uuid("owner_principal_id").references(() => principals.id, { onDelete: "cascade" }),
    gtin: text("gtin").notNull(),
    /** Only for the codes a chain prints itself: they mean nothing in another one. */
    retailerId: uuid("retailer_id").references(() => retailers.id, { onDelete: "cascade" }),
    /** Null only for «Non è un alimento». */
    ingredientId: uuid("ingredient_id").references(() => ingredients.id, { onDelete: "cascade" }),
    isFood: boolean("is_food").notNull(),
    name: text("name"),
    brand: text("brand"),
    quantity: qty("quantity"),
    unit: unit("unit"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("barcode_foods_uq").on(t.ownerPrincipalId, t.gtin, t.retailerId).nullsNotDistinct(),
    index("barcode_foods_gtin_idx").on(t.gtin),
    index("barcode_foods_ingredient_idx").on(t.ingredientId),
    check("barcode_foods_private_owner", sql`(${t.scope} = 'public') = (${t.ownerPrincipalId} is null)`),
    check("barcode_foods_gtin", sql`${t.gtin} ~ '^([0-9]{8}|[0-9]{13,14})$'`),
    check("barcode_foods_food", sql`${t.isFood} = (${t.ingredientId} is not null)`),
    check("barcode_foods_qty", sql`(${t.quantity} is null) = (${t.unit} is null) and (${t.quantity} is null or ${t.quantity} > 0)`),
    check("barcode_foods_name_len", sql`${t.name} is null or char_length(${t.name}) between 1 and 160`),
    check("barcode_foods_brand_len", sql`${t.brand} is null or char_length(${t.brand}) between 1 and 80`),
  ],
);

/**
 * «Cambia prodotto» (docs/algoritmi/spesa.md A.4): the product a person, or a house for its lists, buys
 * for a food in one chain; in a store of no chain, in that store. The brand is the product's own.
 */
export const productPreferences = pgTable(
  "product_preferences",
  {
    id: id(),
    ownerPrincipalId: uuid("owner_principal_id").references(() => principals.id, { onDelete: "cascade" }),
    houseId: uuid("house_id").references(() => houses.id, { onDelete: "cascade" }),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => ingredients.id, { onDelete: "cascade" }),
    retailerId: uuid("retailer_id").references(() => retailers.id, { onDelete: "cascade" }),
    storeId: uuid("store_id").references(() => stores.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    /** Who chose, for a house; null when they are gone. */
    chosenByPrincipalId: uuid("chosen_by_principal_id").references(() => principals.id, { onDelete: "set null" }),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("product_preferences_uq").on(t.ownerPrincipalId, t.houseId, t.ingredientId, t.retailerId, t.storeId).nullsNotDistinct(),
    index("product_preferences_house_idx").on(t.houseId),
    index("product_preferences_ingredient_idx").on(t.ingredientId),
    index("product_preferences_product_idx").on(t.productId),
    index("product_preferences_store_idx").on(t.storeId),
    index("product_preferences_chosen_by_idx").on(t.chosenByPrincipalId),
    check("product_preferences_one_owner", sql`num_nonnulls(${t.ownerPrincipalId}, ${t.houseId}) = 1`),
    check("product_preferences_one_place", sql`num_nonnulls(${t.retailerId}, ${t.storeId}) = 1`),
  ],
);

/** «Ho la carta» of a chain (docs/algoritmi/spesa.md A.5). Only that: never its number. */
export const loyaltyCards = pgTable(
  "loyalty_cards",
  {
    principalId: uuid("principal_id")
      .notNull()
      .references(() => principals.id, { onDelete: "cascade" }),
    retailerId: uuid("retailer_id")
      .notNull()
      .references(() => retailers.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.principalId, t.retailerId] }), index("loyalty_cards_retailer_idx").on(t.retailerId)],
);

/** When two stores are worth it for this person (docs/algoritmi/spesa.md §7.2). No row: the defaults. */
export const twoStoresSettings = pgTable(
  "two_stores_settings",
  {
    principalId: uuid("principal_id")
      .primaryKey()
      .references(() => principals.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull(),
    minSavingCents: integer("min_saving_cents").notNull(),
    maxDistanceMeters: integer("max_distance_meters").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [check("two_stores_settings_amounts", sql`${t.minSavingCents} >= 0 and ${t.maxDistanceMeters} > 0`)],
);

/**
 * An Open Food Facts category that is one food of ours, from a reviewed file (codice-a-barre.md §4, step 3).
 * Without a food it is one that is none of ours: a product in it gets no proposal from its categories.
 */
export const offCategoryIngredients = pgTable("off_category_ingredients", {
  category: text("category").primaryKey(),
  ingredientId: uuid("ingredient_id").references(() => ingredients.id, { onDelete: "cascade" }),
});

// ---------------------------------------------------------------------------
// «Una voce personale» for the steps (docs/algoritmi/voce-cucina.md)
// ---------------------------------------------------------------------------

/** Small files only: drizzle has no `bytea` of its own. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/** The versions of the voice the generator has asked for; the current one is the last asked. */
export const voiceVersions = pgTable("voice_versions", {
  version: text("version").primaryKey(),
  firstAskedAt: timestamp("first_asked_at", { withTimezone: true }).notNull(),
  lastAskedAt: timestamp("last_asked_at", { withTimezone: true }).notNull(),
});

/**
 * The texts handed to the generator, and only those: an audio with any other key is refused. The
 * text itself is not kept, only its hash; `key` is the hash of the text and the version together.
 */
export const voiceTexts = pgTable(
  "voice_texts",
  {
    key: text("key").primaryKey(),
    version: text("version")
      .notNull()
      .references(() => voiceVersions.version, { onDelete: "cascade" }),
    /** The same in every version: it says when an old audio has its new one. */
    textHash: text("text_hash").notNull(),
    /** Estimated length, what the daily quota counts. */
    seconds: integer("seconds").notNull(),
    handedAt: timestamp("handed_at", { withTimezone: true }).notNull(),
    /** Nobody else gets it until then; null once its audio or its failure has arrived. */
    reservedUntil: timestamp("reserved_until", { withTimezone: true }),
    failures: integer("failures").notNull().default(0),
    /** Since when no step uses it; null while one does. Written by the nightly cleanup. */
    orphanSince: timestamp("orphan_since", { withTimezone: true }),
  },
  (t) => [
    index("voice_texts_version_hash_idx").on(t.version, t.textHash),
    check("voice_texts_key", sql`${t.key} ~ '^[0-9a-f]{64}$'`),
    check("voice_texts_seconds", sql`${t.seconds} > 0`),
    check("voice_texts_failures", sql`${t.failures} >= 0`),
  ],
);

/** The audio, apart from its text so that no query reads the bytes without meaning to. */
export const voiceAudio = pgTable(
  "voice_audio",
  {
    key: text("key")
      .primaryKey()
      .references(() => voiceTexts.key, { onDelete: "cascade" }),
    data: bytea("data").notNull(),
    bytes: integer("bytes").notNull(),
    durationMs: integer("duration_ms").notNull(),
    createdAt: createdAt(),
  },
  (t) => [check("voice_audio_bytes", sql`${t.bytes} between 1 and 1048576 and octet_length(${t.data}) = ${t.bytes}`)],
);

/** Recipes someone wanted to hear and that had no audio. Which recipe and when, never who. */
export const voiceRequests = pgTable("voice_requests", {
  recipeId: uuid("recipe_id")
    .primaryKey()
    .references(() => recipes.id, { onDelete: "cascade" }),
  /** Its place in the queue. */
  askedAt: timestamp("asked_at", { withTimezone: true }).notNull(),
  /** What it expires from. */
  lastAskedAt: timestamp("last_asked_at", { withTimezone: true }).notNull(),
});

/** Seconds of audio handed out on each day of Rome: the daily quota survives a restart of either side. */
export const voiceDays = pgTable("voice_days", {
  day: date("day", { mode: "string" }).primaryKey(),
  seconds: integer("seconds").notNull(),
});
