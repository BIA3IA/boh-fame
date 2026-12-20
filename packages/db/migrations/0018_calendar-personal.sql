-- Personal calendar (docs/algoritmi/calendario.md §14, step 1): additions only. The backfill and the two
-- triggers at the end were added by hand before this file was ever applied: every account and every
-- house gets its calendar now, and every new one gets it in the same transaction that creates it.
-- Running the backfill twice changes nothing (ON CONFLICT DO NOTHING on the partial unique indexes).
CREATE TYPE "public"."meal_kind" AS ENUM('recipe', 'free', 'leftovers');--> statement-breakpoint
CREATE TYPE "public"."meal_slot" AS ENUM('breakfast', 'lunch', 'snack', 'dinner', 'dessert');--> statement-breakpoint
CREATE TABLE "calendars" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_principal_id" uuid,
	"house_id" uuid,
	"settings" jsonb DEFAULT '{"pinnedSlots":[],"weekdayMaxMinutes":null}'::jsonb NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendars_one_owner" CHECK (num_nonnulls("calendars"."owner_principal_id", "calendars"."house_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "meals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"calendar_id" uuid NOT NULL,
	"date" date NOT NULL,
	"slot" "meal_slot" NOT NULL,
	"position" integer NOT NULL,
	"kind" "meal_kind" NOT NULL,
	"recipe_id" uuid,
	"title" text NOT NULL,
	"servings" integer,
	"servings_follow_table" boolean DEFAULT false NOT NULL,
	"note" text,
	"created_by_principal_id" uuid,
	"updated_by_principal_id" uuid,
	"deleted_at" timestamp with time zone,
	"deleted_by_principal_id" uuid,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meals_title_len" CHECK (char_length("meals"."title") between 1 and 200),
	CONSTRAINT "meals_free_shape" CHECK ("meals"."kind" <> 'free' or (char_length("meals"."title") <= 80 and "meals"."servings" is null and "meals"."recipe_id" is null)),
	CONSTRAINT "meals_servings_known" CHECK ("meals"."kind" not in ('recipe', 'leftovers') or "meals"."servings" is not null),
	CONSTRAINT "meals_servings_range" CHECK ("meals"."servings" is null or "meals"."servings" between 1 and 50),
	CONSTRAINT "meals_leftovers_no_recipe" CHECK ("meals"."kind" <> 'leftovers' or "meals"."recipe_id" is null),
	CONSTRAINT "meals_position_range" CHECK ("meals"."position" between 0 and 2),
	CONSTRAINT "meals_note_len" CHECK ("meals"."note" is null or char_length("meals"."note") <= 200)
);
--> statement-breakpoint
ALTER TABLE "calendars" ADD CONSTRAINT "calendars_owner_principal_id_principals_id_fk" FOREIGN KEY ("owner_principal_id") REFERENCES "public"."principals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendars" ADD CONSTRAINT "calendars_house_id_houses_id_fk" FOREIGN KEY ("house_id") REFERENCES "public"."houses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meals" ADD CONSTRAINT "meals_calendar_id_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."calendars"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meals" ADD CONSTRAINT "meals_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meals" ADD CONSTRAINT "meals_created_by_principal_id_principals_id_fk" FOREIGN KEY ("created_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meals" ADD CONSTRAINT "meals_updated_by_principal_id_principals_id_fk" FOREIGN KEY ("updated_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meals" ADD CONSTRAINT "meals_deleted_by_principal_id_principals_id_fk" FOREIGN KEY ("deleted_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "calendars_owner_uq" ON "calendars" USING btree ("owner_principal_id") WHERE "calendars"."owner_principal_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "calendars_house_uq" ON "calendars" USING btree ("house_id") WHERE "calendars"."house_id" is not null;--> statement-breakpoint
CREATE INDEX "meals_calendar_date_idx" ON "meals" USING btree ("calendar_id","date") WHERE "meals"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "meals_deleted_idx" ON "meals" USING btree ("deleted_at");--> statement-breakpoint
CREATE INDEX "meals_date_idx" ON "meals" USING btree ("date");--> statement-breakpoint
CREATE INDEX "meals_created_by_idx" ON "meals" USING btree ("created_by_principal_id");--> statement-breakpoint
CREATE INDEX "meals_recipe_idx" ON "meals" USING btree ("recipe_id");--> statement-breakpoint
INSERT INTO "calendars" ("owner_principal_id") SELECT "id" FROM "principals" WHERE "kind" = 'account' ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "calendars" ("house_id") SELECT "id" FROM "houses" ON CONFLICT DO NOTHING;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "calendars_for_account"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF NEW."kind" = 'account' THEN
		INSERT INTO "calendars" ("owner_principal_id") VALUES (NEW."id") ON CONFLICT DO NOTHING;
	END IF;
	RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "calendars_for_house"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO "calendars" ("house_id") VALUES (NEW."id") ON CONFLICT DO NOTHING;
	RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "principals_calendar" AFTER INSERT OR UPDATE OF "kind" ON "principals" FOR EACH ROW EXECUTE FUNCTION "calendars_for_account"();--> statement-breakpoint
CREATE TRIGGER "houses_calendar" AFTER INSERT ON "houses" FOR EACH ROW EXECUTE FUNCTION "calendars_for_house"();
