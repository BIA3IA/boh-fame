CREATE TYPE "public"."alias_status" AS ENUM('approved', 'pending', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."difficulty" AS ENUM('very_easy', 'easy', 'medium', 'hard', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."dimension" AS ENUM('mass', 'volume', 'count');--> statement-breakpoint
CREATE TYPE "public"."quantity_kind" AS ENUM('exact', 'range', 'to_taste', 'unspecified');--> statement-breakpoint
CREATE TYPE "public"."recipe_status" AS ENUM('draft', 'needs_review', 'ready', 'archived');--> statement-breakpoint
CREATE TYPE "public"."recipe_visibility" AS ENUM('public_curated', 'private', 'room_shared');--> statement-breakpoint
CREATE TYPE "public"."resolution_status" AS ENUM('confirmed', 'inferred', 'unresolved');--> statement-breakpoint
CREATE TYPE "public"."scaling_strategy" AS ENUM('linear', 'fixed', 'to_taste', 'manual');--> statement-breakpoint
CREATE TYPE "public"."tag_type" AS ENUM('category', 'occasion', 'attribute');--> statement-breakpoint
CREATE TYPE "public"."unit" AS ENUM('mg', 'g', 'kg', 'ml', 'cl', 'l', 'piece');--> statement-breakpoint
CREATE TYPE "public"."yield_kind" AS ENUM('servings', 'pieces', 'weight', 'unknown');--> statement-breakpoint
CREATE TABLE "favorites" (
	"principal_id" uuid NOT NULL,
	"recipe_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "favorites_principal_id_recipe_id_pk" PRIMARY KEY("principal_id","recipe_id")
);
--> statement-breakpoint
CREATE TABLE "ingredient_aliases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"alias_normalized" text NOT NULL,
	"locale" text DEFAULT 'it' NOT NULL,
	"ingredient_id" uuid NOT NULL,
	"scope" "scope" DEFAULT 'public' NOT NULL,
	"owner_principal_id" uuid,
	"status" "alias_status" DEFAULT 'approved' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ingredient_aliases_uq" UNIQUE NULLS NOT DISTINCT("alias_normalized","ingredient_id","owner_principal_id"),
	CONSTRAINT "ingredient_aliases_private_owner" CHECK (("ingredient_aliases"."scope" = 'public') = ("ingredient_aliases"."owner_principal_id" is null))
);
--> statement-breakpoint
CREATE TABLE "ingredients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"canonical_name" text NOT NULL,
	"base_dimension" "dimension",
	"attributes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ingredients_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "recipe_ingredients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recipe_version_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"section" text,
	"raw_text" text NOT NULL,
	"name" text NOT NULL,
	"ingredient_id" uuid,
	"resolution_status" "resolution_status" DEFAULT 'unresolved' NOT NULL,
	"quantity_kind" "quantity_kind" NOT NULL,
	"quantity_min" numeric(20, 6),
	"quantity_max" numeric(20, 6),
	"unit" "unit",
	"unit_text" text,
	"preparation_note" text,
	"optional" boolean DEFAULT false NOT NULL,
	"alternative_group" text,
	"scaling" "scaling_strategy" DEFAULT 'linear' NOT NULL,
	CONSTRAINT "recipe_ingredients_qty_nonneg" CHECK (coalesce("recipe_ingredients"."quantity_min", 0) >= 0 and coalesce("recipe_ingredients"."quantity_max", 0) >= 0),
	CONSTRAINT "recipe_ingredients_qty_order" CHECK ("recipe_ingredients"."quantity_min" is null or "recipe_ingredients"."quantity_max" is null or "recipe_ingredients"."quantity_min" <= "recipe_ingredients"."quantity_max"),
	CONSTRAINT "recipe_ingredients_qty_kind" CHECK (("recipe_ingredients"."quantity_kind" in ('exact', 'range')) = ("recipe_ingredients"."quantity_min" is not null and "recipe_ingredients"."quantity_max" is not null))
);
--> statement-breakpoint
CREATE TABLE "recipe_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recipe_version_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"section" text,
	"text" text NOT NULL,
	"timer_seconds" integer
);
--> statement-breakpoint
CREATE TABLE "recipe_version_tags" (
	"recipe_version_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	CONSTRAINT "recipe_version_tags_recipe_version_id_tag_id_pk" PRIMARY KEY("recipe_version_id","tag_id")
);
--> statement-breakpoint
CREATE TABLE "recipe_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recipe_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"language" text DEFAULT 'it' NOT NULL,
	"author" text,
	"yield_raw" text,
	"yield_kind" "yield_kind" NOT NULL,
	"yield_value" numeric(20, 6),
	"prep_minutes" integer,
	"cook_minutes" integer,
	"rest_minutes" integer,
	"active_minutes" integer,
	"total_minutes" integer,
	"total_is_derived" boolean DEFAULT false NOT NULL,
	"difficulty" "difficulty" DEFAULT 'unknown' NOT NULL,
	"image_url" text,
	"image_alt" text,
	"provenance" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"created_by_principal_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recipe_versions_title_len" CHECK (char_length("recipe_versions"."title") between 1 and 160),
	CONSTRAINT "recipe_versions_yield_unknown" CHECK ("recipe_versions"."yield_kind" <> 'unknown' or "recipe_versions"."yield_value" is null),
	CONSTRAINT "recipe_versions_yield_positive" CHECK ("recipe_versions"."yield_value" is null or "recipe_versions"."yield_value" > 0)
);
--> statement-breakpoint
CREATE TABLE "recipes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_principal_id" uuid,
	"visibility" "recipe_visibility" NOT NULL,
	"source_id" uuid NOT NULL,
	"canonical_url" text,
	"external_id" text,
	"slug" text NOT NULL,
	"status" "recipe_status" DEFAULT 'ready' NOT NULL,
	"current_version_id" uuid,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recipes_owner_visibility" CHECK (("recipes"."visibility" = 'public_curated') = ("recipes"."owner_principal_id" is null))
);
--> statement-breakpoint
CREATE TABLE "tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" "tag_type" NOT NULL,
	"slug" text NOT NULL,
	"label" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_principal_id_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingredient_aliases" ADD CONSTRAINT "ingredient_aliases_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingredient_aliases" ADD CONSTRAINT "ingredient_aliases_owner_principal_id_principals_id_fk" FOREIGN KEY ("owner_principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_ingredients" ADD CONSTRAINT "recipe_ingredients_recipe_version_id_recipe_versions_id_fk" FOREIGN KEY ("recipe_version_id") REFERENCES "public"."recipe_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_ingredients" ADD CONSTRAINT "recipe_ingredients_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_steps" ADD CONSTRAINT "recipe_steps_recipe_version_id_recipe_versions_id_fk" FOREIGN KEY ("recipe_version_id") REFERENCES "public"."recipe_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_version_tags" ADD CONSTRAINT "recipe_version_tags_recipe_version_id_recipe_versions_id_fk" FOREIGN KEY ("recipe_version_id") REFERENCES "public"."recipe_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_version_tags" ADD CONSTRAINT "recipe_version_tags_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_versions" ADD CONSTRAINT "recipe_versions_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_versions" ADD CONSTRAINT "recipe_versions_created_by_principal_id_principals_id_fk" FOREIGN KEY ("created_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipes" ADD CONSTRAINT "recipes_owner_principal_id_principals_id_fk" FOREIGN KEY ("owner_principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipes" ADD CONSTRAINT "recipes_source_id_recipe_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."recipe_sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipes" ADD CONSTRAINT "recipes_current_version_id_recipe_versions_id_fk" FOREIGN KEY ("current_version_id") REFERENCES "public"."recipe_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ingredient_aliases_alias_idx" ON "ingredient_aliases" USING btree ("alias_normalized");--> statement-breakpoint
CREATE UNIQUE INDEX "recipe_ingredients_position_uq" ON "recipe_ingredients" USING btree ("recipe_version_id","position");--> statement-breakpoint
CREATE INDEX "recipe_ingredients_ingredient_idx" ON "recipe_ingredients" USING btree ("ingredient_id");--> statement-breakpoint
CREATE UNIQUE INDEX "recipe_steps_position_uq" ON "recipe_steps" USING btree ("recipe_version_id","position");--> statement-breakpoint
CREATE INDEX "recipe_version_tags_tag_idx" ON "recipe_version_tags" USING btree ("tag_id");--> statement-breakpoint
CREATE UNIQUE INDEX "recipe_versions_revision_uq" ON "recipe_versions" USING btree ("recipe_id","revision");--> statement-breakpoint
CREATE INDEX "recipes_owner_idx" ON "recipes" USING btree ("owner_principal_id");--> statement-breakpoint
CREATE INDEX "recipes_visibility_idx" ON "recipes" USING btree ("visibility","status");--> statement-breakpoint
CREATE UNIQUE INDEX "recipes_source_external_uq" ON "recipes" USING btree ("source_id","external_id",coalesce("owner_principal_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "recipes"."external_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "recipes_url_scope_uq" ON "recipes" USING btree ("canonical_url",coalesce("owner_principal_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "recipes"."canonical_url" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "tags_type_slug_uq" ON "tags" USING btree ("type","slug");