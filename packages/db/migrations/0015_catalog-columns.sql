-- Catalogue of ingredients and units, step 1 (docs/algoritmi/alimenti.md §10): additions only, every new
-- column empty or with a default, so the previous release keeps working on this database. The old unique
-- key of unit_conversions stays (the previous release's seed names it in ON CONFLICT). The backfill at the
-- end was added by hand before this file was ever applied: every public alias of today was written by the
-- seed (nothing else writes public aliases), every private one by its owner. Running it twice changes nothing.
CREATE TYPE "public"."alias_kind" AS ENUM('sinonimo', 'plurale', 'abbreviazione', 'regionale', 'refuso');--> statement-breakpoint
CREATE TYPE "public"."alias_source" AS ENUM('seed', 'operatore', 'utente', 'wikidata');--> statement-breakpoint
CREATE TYPE "public"."conversion_size" AS ENUM('small', 'medium', 'large');--> statement-breakpoint
CREATE TYPE "public"."ingredient_status" AS ENUM('approved', 'pending', 'merged');--> statement-breakpoint
CREATE TYPE "public"."match_method" AS ENUM('alias', 'variety', 'fuzzy', 'person');--> statement-breakpoint
ALTER TYPE "public"."department" ADD VALUE 'pane_forno';--> statement-breakpoint
ALTER TYPE "public"."department" ADD VALUE 'bevande';--> statement-breakpoint
ALTER TYPE "public"."department" ADD VALUE 'spezie_condimenti';--> statement-breakpoint
CREATE TABLE "recipe_ingredient_corrections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"principal_id" uuid NOT NULL,
	"recipe_ingredient_id" uuid NOT NULL,
	"ingredient_id" uuid NOT NULL,
	"review_status" "alias_status" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ingredient_aliases" ADD COLUMN "kind" "alias_kind";--> statement-breakpoint
ALTER TABLE "ingredient_aliases" ADD COLUMN "source" "alias_source";--> statement-breakpoint
ALTER TABLE "ingredients" ADD COLUMN "plural_name" text;--> statement-breakpoint
ALTER TABLE "ingredients" ADD COLUMN "parent_id" uuid;--> statement-breakpoint
ALTER TABLE "ingredients" ADD COLUMN "accepted_by_parent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ingredients" ADD COLUMN "department" "department";--> statement-breakpoint
ALTER TABLE "ingredients" ADD COLUMN "is_base" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ingredients" ADD COLUMN "shelf_life" jsonb;--> statement-breakpoint
ALTER TABLE "ingredients" ADD COLUMN "vegetarian" boolean;--> statement-breakpoint
ALTER TABLE "ingredients" ADD COLUMN "vegan" boolean;--> statement-breakpoint
ALTER TABLE "ingredients" ADD COLUMN "status" "ingredient_status" DEFAULT 'approved' NOT NULL;--> statement-breakpoint
ALTER TABLE "ingredients" ADD COLUMN "owner_principal_id" uuid;--> statement-breakpoint
ALTER TABLE "ingredients" ADD COLUMN "merged_into_id" uuid;--> statement-breakpoint
ALTER TABLE "ingredients" ADD COLUMN "external_refs" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "recipe_ingredients" ADD COLUMN "match_method" "match_method";--> statement-breakpoint
ALTER TABLE "recipe_ingredients" ADD COLUMN "matcher_version" integer;--> statement-breakpoint
ALTER TABLE "unit_conversions" ADD COLUMN "size" "conversion_size";--> statement-breakpoint
ALTER TABLE "recipe_ingredient_corrections" ADD CONSTRAINT "recipe_ingredient_corrections_principal_id_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_ingredient_corrections" ADD CONSTRAINT "recipe_ingredient_corrections_recipe_ingredient_id_recipe_ingredients_id_fk" FOREIGN KEY ("recipe_ingredient_id") REFERENCES "public"."recipe_ingredients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_ingredient_corrections" ADD CONSTRAINT "recipe_ingredient_corrections_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recipe_ingredient_corrections_uq" ON "recipe_ingredient_corrections" USING btree ("principal_id","recipe_ingredient_id");--> statement-breakpoint
CREATE INDEX "recipe_ingredient_corrections_line_idx" ON "recipe_ingredient_corrections" USING btree ("recipe_ingredient_id");--> statement-breakpoint
CREATE INDEX "recipe_ingredient_corrections_ingredient_idx" ON "recipe_ingredient_corrections" USING btree ("ingredient_id");--> statement-breakpoint
ALTER TABLE "ingredients" ADD CONSTRAINT "ingredients_parent_id_ingredients_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."ingredients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingredients" ADD CONSTRAINT "ingredients_owner_principal_id_principals_id_fk" FOREIGN KEY ("owner_principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingredients" ADD CONSTRAINT "ingredients_merged_into_id_ingredients_id_fk" FOREIGN KEY ("merged_into_id") REFERENCES "public"."ingredients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ingredients_parent_idx" ON "ingredients" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "ingredients_owner_idx" ON "ingredients" USING btree ("owner_principal_id");--> statement-breakpoint
CREATE INDEX "ingredients_merged_into_idx" ON "ingredients" USING btree ("merged_into_id");--> statement-breakpoint
ALTER TABLE "unit_conversions" ADD CONSTRAINT "unit_conversions_size_uq" UNIQUE NULLS NOT DISTINCT("ingredient_id","from_unit","from_unit_text","to_unit","size");--> statement-breakpoint
ALTER TABLE "ingredients" ADD CONSTRAINT "ingredients_no_self_redirect" CHECK ("ingredients"."merged_into_id" <> "ingredients"."id");--> statement-breakpoint
ALTER TABLE "ingredients" ADD CONSTRAINT "ingredients_no_self_parent" CHECK ("ingredients"."parent_id" <> "ingredients"."id");--> statement-breakpoint
ALTER TABLE "ingredients" ADD CONSTRAINT "ingredients_merged_redirect" CHECK (("ingredients"."status" = 'merged') = ("ingredients"."merged_into_id" is not null));--> statement-breakpoint
ALTER TABLE "ingredients" ADD CONSTRAINT "ingredients_accepted_needs_parent" CHECK ("ingredients"."parent_id" is not null or not "ingredients"."accepted_by_parent");--> statement-breakpoint
ALTER TABLE "ingredients" ADD CONSTRAINT "ingredients_shelf_life_object" CHECK ("ingredients"."shelf_life" is null or jsonb_typeof("ingredients"."shelf_life") = 'object');--> statement-breakpoint
ALTER TABLE "ingredients" ADD CONSTRAINT "ingredients_external_refs_object" CHECK (jsonb_typeof("ingredients"."external_refs") = 'object');--> statement-breakpoint
UPDATE "ingredient_aliases" SET "source" = CASE WHEN "owner_principal_id" IS NULL THEN 'seed'::"alias_source" ELSE 'utente'::"alias_source" END WHERE "source" IS NULL;
