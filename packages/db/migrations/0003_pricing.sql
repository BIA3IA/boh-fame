CREATE TYPE "public"."availability" AS ENUM('available', 'unavailable', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."inventory_event_type" AS ENUM('purchase', 'consumption');--> statement-breakpoint
CREATE TYPE "public"."lot_quantity_state" AS ENUM('known', 'present_unknown', 'absent', 'check_expiry');--> statement-breakpoint
CREATE TYPE "public"."match_status" AS ENUM('approved', 'candidate', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."observed_at_precision" AS ENUM('instant', 'date');--> statement-breakpoint
CREATE TABLE "inventory_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pantry_id" uuid NOT NULL,
	"type" "inventory_event_type" NOT NULL,
	"operation_id" text NOT NULL,
	"payload_hash" text NOT NULL,
	"adjustments" jsonb NOT NULL,
	"result" jsonb NOT NULL,
	"created_by_principal_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pantry_lots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pantry_id" uuid NOT NULL,
	"ingredient_id" uuid NOT NULL,
	"product_id" uuid,
	"quantity_state" "lot_quantity_state" NOT NULL,
	"quantity" numeric(20, 6),
	"unit" "unit",
	"expires_on" date,
	"note" text,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pantry_lots_qty_nonneg" CHECK ("pantry_lots"."quantity" is null or "pantry_lots"."quantity" >= 0),
	CONSTRAINT "pantry_lots_known_qty" CHECK (("pantry_lots"."quantity_state" = 'known') = ("pantry_lots"."quantity" is not null and "pantry_lots"."unit" is not null)),
	CONSTRAINT "pantry_lots_note_len" CHECK ("pantry_lots"."note" is null or char_length("pantry_lots"."note") <= 200)
);
--> statement-breakpoint
CREATE TABLE "price_observations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"context_id" uuid NOT NULL,
	"price_cents" integer NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"usable_quantity" numeric(20, 6) NOT NULL,
	"usable_unit" "unit" NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"observed_at_precision" "observed_at_precision" NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"valid_from" timestamp with time zone,
	"valid_until" timestamp with time zone,
	"source_type" "data_source_type" NOT NULL,
	"source_url" text,
	"provider_id" uuid,
	"promotion" jsonb,
	"availability" "availability" DEFAULT 'unknown' NOT NULL,
	"owner_principal_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_observations_price_nonneg" CHECK ("price_observations"."price_cents" >= 0),
	CONSTRAINT "price_observations_currency" CHECK ("price_observations"."currency" = 'EUR'),
	CONSTRAINT "price_observations_manual_owner" CHECK ("price_observations"."source_type" <> 'manual' or "price_observations"."owner_principal_id" is not null),
	CONSTRAINT "price_observations_usable_pos" CHECK ("price_observations"."usable_quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "product_matches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"ingredient_id" uuid NOT NULL,
	"status" "match_status" DEFAULT 'approved' NOT NULL,
	"scope" "scope" NOT NULL,
	"owner_principal_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_matches_uq" UNIQUE NULLS NOT DISTINCT("product_id","ingredient_id","owner_principal_id"),
	CONSTRAINT "product_matches_private_owner" CHECK (("product_matches"."scope" = 'public') = ("product_matches"."owner_principal_id" is null))
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_id" uuid,
	"external_id" text,
	"gtin" text,
	"name" text NOT NULL,
	"brand" text,
	"package_label" text NOT NULL,
	"net_quantity" numeric(20, 6),
	"net_unit" "unit",
	"drained_quantity" numeric(20, 6),
	"drained_unit" "unit",
	"usable_quantity" numeric(20, 6) NOT NULL,
	"usable_unit" "unit" NOT NULL,
	"multipack_count" integer,
	"variable_weight" boolean DEFAULT false NOT NULL,
	"increment_quantity" numeric(20, 6),
	"attributes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"scope" "scope" NOT NULL,
	"owner_principal_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "products_private_owner" CHECK (("products"."scope" = 'public') = ("products"."owner_principal_id" is null)),
	CONSTRAINT "products_usable_pos" CHECK ("products"."usable_quantity" > 0),
	CONSTRAINT "products_net_pos" CHECK ("products"."net_quantity" is null or "products"."net_quantity" > 0),
	CONSTRAINT "products_increment_pos" CHECK ("products"."increment_quantity" is null or "products"."increment_quantity" > 0),
	CONSTRAINT "products_multipack" CHECK ("products"."multipack_count" is null or "products"."multipack_count" >= 2),
	CONSTRAINT "products_name_len" CHECK (char_length("products"."name") between 1 and 160)
);
--> statement-breakpoint
CREATE TABLE "quote_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quote_id" uuid NOT NULL,
	"recipe_version_id" uuid,
	"observation_id" uuid
);
--> statement-breakpoint
CREATE TABLE "quotes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_principal_id" uuid NOT NULL,
	"request_hash" text NOT NULL,
	"engine_version" text NOT NULL,
	"sales_context_id" uuid,
	"pantry_id" uuid,
	"pantry_version" integer,
	"data_mode" "data_source_type" NOT NULL,
	"input_snapshot" jsonb NOT NULL,
	"output_snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recheck_after" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "unit_conversions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ingredient_id" uuid,
	"from_unit" "unit",
	"from_unit_text" text,
	"to_unit" "unit" NOT NULL,
	"factor" numeric(20, 6) NOT NULL,
	"provenance" text NOT NULL,
	"status" "alias_status" DEFAULT 'approved' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "unit_conversions_uq" UNIQUE NULLS NOT DISTINCT("ingredient_id","from_unit","from_unit_text","to_unit"),
	CONSTRAINT "unit_conversions_factor_pos" CHECK ("unit_conversions"."factor" > 0),
	CONSTRAINT "unit_conversions_from" CHECK (("unit_conversions"."from_unit" is null) <> ("unit_conversions"."from_unit_text" is null))
);
--> statement-breakpoint
ALTER TABLE "inventory_events" ADD CONSTRAINT "inventory_events_pantry_id_pantries_id_fk" FOREIGN KEY ("pantry_id") REFERENCES "public"."pantries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_events" ADD CONSTRAINT "inventory_events_created_by_principal_id_principals_id_fk" FOREIGN KEY ("created_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pantry_lots" ADD CONSTRAINT "pantry_lots_pantry_id_pantries_id_fk" FOREIGN KEY ("pantry_id") REFERENCES "public"."pantries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pantry_lots" ADD CONSTRAINT "pantry_lots_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pantry_lots" ADD CONSTRAINT "pantry_lots_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_observations" ADD CONSTRAINT "price_observations_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_observations" ADD CONSTRAINT "price_observations_context_id_sales_contexts_id_fk" FOREIGN KEY ("context_id") REFERENCES "public"."sales_contexts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_observations" ADD CONSTRAINT "price_observations_provider_id_price_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."price_providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_observations" ADD CONSTRAINT "price_observations_owner_principal_id_principals_id_fk" FOREIGN KEY ("owner_principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_matches" ADD CONSTRAINT "product_matches_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_matches" ADD CONSTRAINT "product_matches_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_matches" ADD CONSTRAINT "product_matches_owner_principal_id_principals_id_fk" FOREIGN KEY ("owner_principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_provider_id_price_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."price_providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_owner_principal_id_principals_id_fk" FOREIGN KEY ("owner_principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_links" ADD CONSTRAINT "quote_links_quote_id_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "public"."quotes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_links" ADD CONSTRAINT "quote_links_recipe_version_id_recipe_versions_id_fk" FOREIGN KEY ("recipe_version_id") REFERENCES "public"."recipe_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_links" ADD CONSTRAINT "quote_links_observation_id_price_observations_id_fk" FOREIGN KEY ("observation_id") REFERENCES "public"."price_observations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_owner_principal_id_principals_id_fk" FOREIGN KEY ("owner_principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_sales_context_id_sales_contexts_id_fk" FOREIGN KEY ("sales_context_id") REFERENCES "public"."sales_contexts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_pantry_id_pantries_id_fk" FOREIGN KEY ("pantry_id") REFERENCES "public"."pantries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit_conversions" ADD CONSTRAINT "unit_conversions_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "inventory_events_operation_uq" ON "inventory_events" USING btree ("pantry_id","operation_id");--> statement-breakpoint
CREATE INDEX "pantry_lots_pantry_idx" ON "pantry_lots" USING btree ("pantry_id","ingredient_id");--> statement-breakpoint
CREATE INDEX "price_observations_lookup_idx" ON "price_observations" USING btree ("context_id","product_id","observed_at");--> statement-breakpoint
CREATE INDEX "product_matches_ingredient_idx" ON "product_matches" USING btree ("ingredient_id");--> statement-breakpoint
CREATE INDEX "products_owner_idx" ON "products" USING btree ("owner_principal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "products_provider_external_uq" ON "products" USING btree ("provider_id","external_id") WHERE "products"."external_id" is not null;--> statement-breakpoint
CREATE INDEX "quote_links_quote_idx" ON "quote_links" USING btree ("quote_id");--> statement-breakpoint
CREATE INDEX "quotes_owner_created_idx" ON "quotes" USING btree ("owner_principal_id","created_at");