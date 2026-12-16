CREATE TABLE "provider_product_mappings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_id" uuid NOT NULL,
	"gtin" text NOT NULL,
	"ingredient_id" uuid NOT NULL,
	"status" "match_status" DEFAULT 'candidate' NOT NULL,
	"name" text NOT NULL,
	"brand" text,
	"package_label" text NOT NULL,
	"usable_quantity" numeric(20, 6) NOT NULL,
	"usable_unit" "unit" NOT NULL,
	"variable_weight" boolean DEFAULT false NOT NULL,
	"review_note" text,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_product_mappings_gtin" CHECK ("provider_product_mappings"."gtin" ~ '^[0-9]{8,14}$'),
	CONSTRAINT "provider_product_mappings_usable_pos" CHECK ("provider_product_mappings"."usable_quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "price_observations" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "price_observations" ADD COLUMN "provenance" jsonb;--> statement-breakpoint
ALTER TABLE "price_providers" ADD COLUMN "last_failure_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "price_providers" ADD COLUMN "last_error" text;--> statement-breakpoint
ALTER TABLE "sales_contexts" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "provider_product_mappings" ADD CONSTRAINT "provider_product_mappings_provider_id_price_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."price_providers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_product_mappings" ADD CONSTRAINT "provider_product_mappings_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_product_mappings_uq" ON "provider_product_mappings" USING btree ("provider_id","gtin");--> statement-breakpoint
CREATE INDEX "idempotency_records_expires_idx" ON "idempotency_records" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "jobs_dedupe_idx" ON "jobs" USING btree ("dedupe_key");--> statement-breakpoint
CREATE UNIQUE INDEX "price_observations_provider_external_uq" ON "price_observations" USING btree ("provider_id","external_id") WHERE "price_observations"."external_id" is not null;--> statement-breakpoint
CREATE INDEX "principals_expires_idx" ON "principals" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_contexts_provider_external_uq" ON "sales_contexts" USING btree ("provider_id","external_id") WHERE "sales_contexts"."external_id" is not null;--> statement-breakpoint
CREATE INDEX "sessions_expires_idx" ON "sessions" USING btree ("expires_at");