import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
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
