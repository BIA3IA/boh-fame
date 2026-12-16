import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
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

export const principals = pgTable("principals", {
  id: id(),
  kind: principalKind("kind").notNull(),
  createdAt: createdAt(),
  lastActiveAt: timestamp("last_active_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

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
  (t) => [uniqueIndex("sessions_token_hash_uq").on(t.tokenHash), index("sessions_principal_idx").on(t.principalId)],
);

export const theme = pgEnum("theme", ["system", "dark", "light"]);

export const preferences = pgTable("preferences", {
  principalId: uuid("principal_id")
    .primaryKey()
    .references(() => principals.id, { onDelete: "cascade" }),
  locale: text("locale").notNull().default("it-IT"),
  theme: theme("theme").notNull().default("system"),
  version: version(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const pantries = pgTable(
  "pantries",
  {
    id: id(),
    ownerPrincipalId: uuid("owner_principal_id")
      .notNull()
      .references(() => principals.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("pantries_owner_updated_idx").on(t.ownerPrincipalId, t.updatedAt),
    check("pantries_name_len", sql`char_length(${t.name}) between 1 and 80`),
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
    createdAt: createdAt(),
  },
  (t) => [index("stores_city_idx").on(t.city), index("stores_postal_idx").on(t.postalCode)],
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
    area: text("area"),
    channel: channel("channel").notNull(),
    fulfillment: fulfillment("fulfillment"),
    currency: text("currency").notNull().default("EUR"),
    scope: scope("scope").notNull(),
    ownerPrincipalId: uuid("owner_principal_id").references(() => principals.id, { onDelete: "cascade" }),
    dataMode: dataSourceType("data_mode").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("sales_contexts_owner_idx").on(t.ownerPrincipalId),
    check("sales_contexts_store_or_area", sql`${t.storeId} is not null or ${t.area} is not null`),
    check("sales_contexts_private_owner", sql`${t.scope} = 'public' or ${t.ownerPrincipalId} is not null`),
    check("sales_contexts_currency", sql`${t.currency} = 'EUR'`),
  ],
);

// ---------------------------------------------------------------------------
// Recipes and normalization (spec §19.3)
// ---------------------------------------------------------------------------

const NIL_UUID = sql.raw("'00000000-0000-0000-0000-000000000000'::uuid");
const qty = (name: string) => numeric(name, { precision: 20, scale: 6 });

export const dimension = pgEnum("dimension", ["mass", "volume", "count"]);
export const unit = pgEnum("unit", ["mg", "g", "kg", "ml", "cl", "l", "piece"]);
export const recipeVisibility = pgEnum("recipe_visibility", ["public_curated", "private", "room_shared"]);
export const recipeStatus = pgEnum("recipe_status", ["draft", "needs_review", "ready", "archived"]);
export const difficulty = pgEnum("difficulty", ["very_easy", "easy", "medium", "hard", "unknown"]);
export const yieldKind = pgEnum("yield_kind", ["servings", "pieces", "weight", "unknown"]);
export const quantityKind = pgEnum("quantity_kind", ["exact", "range", "to_taste", "unspecified"]);
export const scalingStrategy = pgEnum("scaling_strategy", ["linear", "fixed", "to_taste", "manual"]);
export const resolutionStatus = pgEnum("resolution_status", ["confirmed", "inferred", "unresolved"]);
export const tagType = pgEnum("tag_type", ["category", "occasion", "attribute"]);
export const aliasStatus = pgEnum("alias_status", ["approved", "pending", "rejected"]);

/** Canonical ingredient (spec §9.1): not a product, not a barcode. */
export const ingredients = pgTable("ingredients", {
  id: id(),
  key: text("key").notNull().unique(),
  canonicalName: text("canonical_name").notNull(),
  baseDimension: dimension("base_dimension"),
  attributes: jsonb("attributes").notNull().default(sql`'{}'::jsonb`),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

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
    createdAt: createdAt(),
  },
  (t) => [
    unique("ingredient_aliases_uq").on(t.aliasNormalized, t.ingredientId, t.ownerPrincipalId).nullsNotDistinct(),
    index("ingredient_aliases_alias_idx").on(t.aliasNormalized),
    check("ingredient_aliases_private_owner", sql`(${t.scope} = 'public') = (${t.ownerPrincipalId} is null)`),
  ],
);

export const recipes = pgTable(
  "recipes",
  {
    id: id(),
    /** null for public curated recipes; otherwise the private owner. */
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
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("recipe_drafts_item_uq").on(t.importItemId),
    index("recipe_drafts_owner_idx").on(t.ownerPrincipalId, t.updatedAt),
  ],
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
    uniqueIndex("jobs_dedupe_active_uq")
      .on(t.dedupeKey)
      .where(sql`${t.dedupeKey} is not null and ${t.status} in ('queued', 'running')`),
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
  (t) => [primaryKey({ columns: [t.principalId, t.operation, t.key] })],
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
 * A verified identity from an OIDC provider (Google). The subject is the
 * provider's stable user id; the email is kept only to show "Accesso come …"
 * and to apply AUTH_ALLOWED_EMAILS (spec §23.7: minimization).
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
