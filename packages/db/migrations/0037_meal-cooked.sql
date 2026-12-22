ALTER TABLE "calendars" ADD COLUMN "pantry_id" uuid;--> statement-breakpoint
ALTER TABLE "calendars" ADD COLUMN "notice" text;--> statement-breakpoint
ALTER TABLE "cooking_records" ADD COLUMN "meal_id" uuid;--> statement-breakpoint
ALTER TABLE "meals" ADD COLUMN "cooked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "meals" ADD COLUMN "cooked_by_principal_id" uuid;--> statement-breakpoint
ALTER TABLE "meals" ADD COLUMN "cooked_recipe_version_id" uuid;--> statement-breakpoint
ALTER TABLE "meals" ADD COLUMN "cook_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "meals" ADD COLUMN "skipped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "calendars" ADD CONSTRAINT "calendars_pantry_id_pantries_id_fk" FOREIGN KEY ("pantry_id") REFERENCES "public"."pantries"("id") ON DELETE set null ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "cooking_records" ADD CONSTRAINT "cooking_records_meal_id_meals_id_fk" FOREIGN KEY ("meal_id") REFERENCES "public"."meals"("id") ON DELETE set null ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "meals" ADD CONSTRAINT "meals_cooked_by_principal_id_principals_id_fk" FOREIGN KEY ("cooked_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE set null ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "meals" ADD CONSTRAINT "meals_cooked_recipe_version_id_recipe_versions_id_fk" FOREIGN KEY ("cooked_recipe_version_id") REFERENCES "public"."recipe_versions"("id") ON DELETE set null ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
CREATE INDEX "calendars_pantry_idx" ON "calendars" USING btree ("pantry_id");--> statement-breakpoint
CREATE INDEX "cooking_records_meal_idx" ON "cooking_records" USING btree ("meal_id");--> statement-breakpoint
CREATE INDEX "meals_cooked_by_idx" ON "meals" USING btree ("cooked_by_principal_id");--> statement-breakpoint
CREATE INDEX "meals_cooked_version_idx" ON "meals" USING btree ("cooked_recipe_version_id");--> statement-breakpoint
ALTER TABLE "meals" ADD CONSTRAINT "meals_cooked_or_skipped" CHECK (num_nonnulls("meals"."cooked_at", "meals"."skipped_at") <= 1);--> statement-breakpoint
ALTER TABLE "meals" ADD CONSTRAINT "meals_cook_count_range" CHECK ("meals"."cook_count" >= 0);--> statement-breakpoint
ALTER TABLE "meals" ADD CONSTRAINT "meals_cooked_not_undecided" CHECK ("meals"."cooked_at" is null or "meals"."kind"::text <> 'undecided');