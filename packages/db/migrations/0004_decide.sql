CREATE TYPE "public"."cook_feedback" AS ENUM('again', 'meh', 'never');--> statement-breakpoint
CREATE TYPE "public"."department" AS ENUM('ortofrutta', 'carne_pesce', 'latticini_uova', 'dispensa', 'surgelati', 'altro');--> statement-breakpoint
CREATE TYPE "public"."item_origin" AS ENUM('recipe', 'manual');--> statement-breakpoint
CREATE TYPE "public"."item_state" AS ENUM('needed', 'not_needed');--> statement-breakpoint
CREATE TYPE "public"."list_status" AS ENUM('active', 'archived');--> statement-breakpoint
CREATE TABLE "cooking_progress" (
	"principal_id" uuid NOT NULL,
	"recipe_version_id" uuid NOT NULL,
	"step_index" integer DEFAULT 0 NOT NULL,
	"timers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cooking_progress_principal_id_recipe_version_id_pk" PRIMARY KEY("principal_id","recipe_version_id"),
	CONSTRAINT "cooking_progress_step_nonneg" CHECK ("cooking_progress"."step_index" >= 0)
);
--> statement-breakpoint
CREATE TABLE "cooking_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_principal_id" uuid NOT NULL,
	"operation_id" text NOT NULL,
	"payload_hash" text NOT NULL,
	"recipe_id" uuid,
	"recipe_version_id" uuid,
	"title" text NOT NULL,
	"servings" integer,
	"feedback" "cook_feedback",
	"note" text,
	"pantry_id" uuid,
	"inventory_event_id" uuid,
	"consumption" jsonb,
	"cooked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cooking_records_note_len" CHECK ("cooking_records"."note" is null or char_length("cooking_records"."note") <= 2000),
	CONSTRAINT "cooking_records_servings_pos" CHECK ("cooking_records"."servings" is null or "cooking_records"."servings" > 0)
);
--> statement-breakpoint
CREATE TABLE "list_recalculations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"list_id" uuid NOT NULL,
	"base_list_version" integer NOT NULL,
	"pantry_version" integer,
	"input_snapshot" jsonb NOT NULL,
	"proposed_quote_id" uuid,
	"proposal" jsonb NOT NULL,
	"proposed_diff" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"applied_at" timestamp with time zone,
	"applied_result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "list_recipe_selections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"list_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"recipe_id" uuid,
	"recipe_version_id" uuid,
	"title" text NOT NULL,
	"input" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shopping_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"list_id" uuid NOT NULL,
	"origin" "item_origin" NOT NULL,
	"item_key" text,
	"content" jsonb,
	"name" text NOT NULL,
	"quantity_text" text,
	"department" "department" DEFAULT 'altro' NOT NULL,
	"note" text,
	"checked" boolean DEFAULT false NOT NULL,
	"checked_at" timestamp with time zone,
	"state" "item_state" DEFAULT 'needed' NOT NULL,
	"top_up" jsonb,
	"paid_cents" integer,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shopping_items_origin_content" CHECK (("shopping_items"."origin" = 'recipe') = ("shopping_items"."content" is not null and "shopping_items"."item_key" is not null)),
	CONSTRAINT "shopping_items_name_len" CHECK (char_length("shopping_items"."name") between 1 and 300),
	CONSTRAINT "shopping_items_note_len" CHECK ("shopping_items"."note" is null or char_length("shopping_items"."note") <= 500),
	CONSTRAINT "shopping_items_paid_nonneg" CHECK ("shopping_items"."paid_cents" is null or "shopping_items"."paid_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "shopping_lists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_principal_id" uuid NOT NULL,
	"name" text NOT NULL,
	"status" "list_status" DEFAULT 'active' NOT NULL,
	"sales_context_id" uuid,
	"pantry_id" uuid,
	"loyalty_eligibility" boolean DEFAULT false NOT NULL,
	"source_quote_id" uuid,
	"data_mode" "data_source_type",
	"covered_by_pantry" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shopping_lists_name_len" CHECK (char_length("shopping_lists"."name") between 1 and 160)
);
--> statement-breakpoint
ALTER TABLE "cooking_progress" ADD CONSTRAINT "cooking_progress_principal_id_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cooking_progress" ADD CONSTRAINT "cooking_progress_recipe_version_id_recipe_versions_id_fk" FOREIGN KEY ("recipe_version_id") REFERENCES "public"."recipe_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cooking_records" ADD CONSTRAINT "cooking_records_owner_principal_id_principals_id_fk" FOREIGN KEY ("owner_principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cooking_records" ADD CONSTRAINT "cooking_records_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cooking_records" ADD CONSTRAINT "cooking_records_recipe_version_id_recipe_versions_id_fk" FOREIGN KEY ("recipe_version_id") REFERENCES "public"."recipe_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cooking_records" ADD CONSTRAINT "cooking_records_pantry_id_pantries_id_fk" FOREIGN KEY ("pantry_id") REFERENCES "public"."pantries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cooking_records" ADD CONSTRAINT "cooking_records_inventory_event_id_inventory_events_id_fk" FOREIGN KEY ("inventory_event_id") REFERENCES "public"."inventory_events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "list_recalculations" ADD CONSTRAINT "list_recalculations_list_id_shopping_lists_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."shopping_lists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "list_recalculations" ADD CONSTRAINT "list_recalculations_proposed_quote_id_quotes_id_fk" FOREIGN KEY ("proposed_quote_id") REFERENCES "public"."quotes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "list_recipe_selections" ADD CONSTRAINT "list_recipe_selections_list_id_shopping_lists_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."shopping_lists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "list_recipe_selections" ADD CONSTRAINT "list_recipe_selections_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "list_recipe_selections" ADD CONSTRAINT "list_recipe_selections_recipe_version_id_recipe_versions_id_fk" FOREIGN KEY ("recipe_version_id") REFERENCES "public"."recipe_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopping_items" ADD CONSTRAINT "shopping_items_list_id_shopping_lists_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."shopping_lists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopping_lists" ADD CONSTRAINT "shopping_lists_owner_principal_id_principals_id_fk" FOREIGN KEY ("owner_principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopping_lists" ADD CONSTRAINT "shopping_lists_sales_context_id_sales_contexts_id_fk" FOREIGN KEY ("sales_context_id") REFERENCES "public"."sales_contexts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopping_lists" ADD CONSTRAINT "shopping_lists_pantry_id_pantries_id_fk" FOREIGN KEY ("pantry_id") REFERENCES "public"."pantries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopping_lists" ADD CONSTRAINT "shopping_lists_source_quote_id_quotes_id_fk" FOREIGN KEY ("source_quote_id") REFERENCES "public"."quotes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cooking_records_operation_uq" ON "cooking_records" USING btree ("owner_principal_id","operation_id");--> statement-breakpoint
CREATE INDEX "cooking_records_owner_cooked_idx" ON "cooking_records" USING btree ("owner_principal_id","cooked_at");--> statement-breakpoint
CREATE INDEX "list_recalculations_list_idx" ON "list_recalculations" USING btree ("list_id");--> statement-breakpoint
CREATE UNIQUE INDEX "list_recipe_selections_position_uq" ON "list_recipe_selections" USING btree ("list_id","position");--> statement-breakpoint
CREATE INDEX "shopping_items_list_idx" ON "shopping_items" USING btree ("list_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shopping_items_key_uq" ON "shopping_items" USING btree ("list_id","item_key") WHERE "shopping_items"."item_key" is not null;--> statement-breakpoint
CREATE INDEX "shopping_lists_owner_updated_idx" ON "shopping_lists" USING btree ("owner_principal_id","updated_at");